package it.cellagent.shell;

import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Bitmap;
import android.hardware.HardwareBuffer;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.List;

/**
 * Aiutante root per la schermata "App aperte". Non è un'activity: lo avvia Cell con
 * `su -c "CLASSPATH=<apk> app_process /system/bin it.cellagent.shell.RecentsHelper <uid di Cell> <apk>"`.
 *
 * Android dà l'elenco delle app recenti con le anteprime, e il permesso di aprirle o chiuderle, solo al gestore dei
 * recenti di sistema (Trebuchet): per questo serve il root. L'aiutante elenca, mostra le anteprime, apre e chiude le
 * app, e prende lo swipe dal bordo basso prima di Android (BottomSwipe): il carosello di Trebuchet non compare e lo
 * swipe riporta solo al cockpit.
 * Risponde solo all'app Cell (controlla l'uid di chi si collega). Esce da solo se l'APK viene aggiornato.
 */
public final class RecentsHelper {
    static final String SOCKET = "it.cellagent.shell.recents";
    private static final String CELL = "it.cellagent.shell";
    private static final int TYPE_RECENTS = 3;
    /** Sostituire la schermata delle app recenti di Trebuchet con la griglia di Cell (si cambia con "config"). */
    private static volatile boolean replaceOverview = true;
    private static volatile long lastLaunch;
    private static volatile boolean debug;
    private static final java.util.concurrent.ScheduledExecutorService timer = java.util.concurrent.Executors.newSingleThreadScheduledExecutor();
    private static final int TYPE_UNDEFINED = 0, TYPE_STANDARD = 1;
    private static Object atm;

    public static void main(String[] args) throws Exception {
        if (args.length > 0 && args[0].equals("selftest")) {
            // prova da adb: elenco e dimensione delle anteprime, poi esce (nessun socket)
            atm = Class.forName("android.app.ActivityTaskManager").getMethod("getService").invoke(null);
            JSONArray tasks = list();
            System.out.println("app: " + tasks.length());
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject t = tasks.getJSONObject(i);
                System.out.println(t.getInt("taskId") + " " + t.getString("pkg") + " anteprima=" + snapshot(t.getInt("taskId")).length() + " caratteri");
            }
            return;
        }
        if (args.length > 0 && args[0].equals("watchtest")) {
            // prova da adb: stampa cosa vede l'ascolto per 12 s (nessun socket, nessuna griglia aperta)
            atm = Class.forName("android.app.ActivityTaskManager").getMethod("getService").invoke(null);
            debug = true;
            replaceOverview = true;
            watchOverview();
            System.out.println("in ascolto");
            Thread.sleep(12_000);
            System.exit(0);
        }
        if (args.length > 0 && args[0].equals("swipetest")) {
            // prova da adb: per 20 s (o i secondi dati) prende lo swipe dal basso e stampa cosa farebbe (non apre niente)
            BottomSwipe.start(() -> System.out.println("→ tornerei al cockpit"), () -> true, true);
            System.out.println("in ascolto");
            Thread.sleep(args.length > 1 ? Integer.parseInt(args[1]) * 1000L : 20_000);
            System.exit(0);
        }
        int allowedUid = Integer.parseInt(args[0]);
        String apk = args.length > 1 ? args[1] : null;
        atm = Class.forName("android.app.ActivityTaskManager").getMethod("getService").invoke(null);
        LocalServerSocket server;
        try {
            server = new LocalServerSocket(SOCKET);
        } catch (IOException e) {
            return; // un aiutante è già in ascolto
        }
        try {
            watchOverview();
        } catch (Throwable ignored) {
            // senza l'ascolto la griglia funziona lo stesso: solo il carosello di Android resta com'è
        }
        try {
            // lo swipe dal basso lo prende Cell prima di Android: il carosello non compare proprio
            BottomSwipe.start(() -> timer.execute(RecentsHelper::swipeUp), () -> replaceOverview, false);
        } catch (Throwable ignored) {
            // senza monitor dei tocchi resta il ripiego: si sostituisce il carosello appena compare (watchOverview)
        }
        if (apk != null) {
            // Cell aggiornata: questo aiutante ha il codice vecchio, esce (Cell ne avvia uno nuovo quando torna davanti)
            timer.scheduleWithFixedDelay(() -> {
                if (!new File(apk).exists()) System.exit(0);
            }, 15, 15, java.util.concurrent.TimeUnit.SECONDS);
        }
        while (true) {
            LocalSocket s = server.accept();
            try {
                if (s.getPeerCredentials().getUid() != allowedUid) continue; // solo l'app Cell
                BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), "UTF-8"));
                String line = in.readLine();
                String out;
                boolean stale = apk != null && !new File(apk).exists(); // Cell è stata aggiornata: va il codice nuovo
                try {
                    out = stale ? new JSONObject().put("error", "aggiornato").toString() : handle(new JSONObject(line == null ? "{}" : line)).toString();
                } catch (Throwable t) {
                    out = new JSONObject().put("error", String.valueOf(t)).toString();
                }
                if (stale) {
                    OutputStream os = s.getOutputStream();
                    os.write((out + "\n").getBytes("UTF-8"));
                    os.flush();
                    s.close();
                    System.exit(0);
                }
                OutputStream os = s.getOutputStream();
                os.write((out + "\n").getBytes("UTF-8"));
                os.flush();
            } catch (Throwable ignored) {
            } finally {
                try {
                    s.close();
                } catch (IOException ignored) {
                }
            }
            if (apk != null && !new File(apk).exists()) System.exit(0); // app aggiornata: si riparte col codice nuovo
        }
    }

    private static JSONObject handle(JSONObject req) throws Exception {
        switch (req.optString("cmd")) {
            case "ping":
                return new JSONObject().put("ok", true).put("replaceOverview", replaceOverview);
            case "config":
                if (req.has("replaceOverview")) replaceOverview = req.getBoolean("replaceOverview");
                return new JSONObject().put("replaceOverview", replaceOverview);
            case "list":
                return new JSONObject().put("tasks", list());
            case "snapshot":
                return new JSONObject().put("jpeg", snapshot(req.getInt("taskId")));
            case "open":
                return new JSONObject().put("ok", open(req.getInt("taskId")));
            case "close":
                return new JSONObject().put("ok", close(req.getInt("taskId")));
            default:
                throw new IllegalArgumentException("comando sconosciuto");
        }
    }

    // ------------------------------------------------------------------ elenco

    private static JSONArray list() throws Exception {
        Method m = method("getRecentTasks", 3);
        Object slice = m.invoke(atm, 60, 0x0002 /* RECENT_IGNORE_UNAVAILABLE */, 0 /* utente principale */);
        List<?> tasks = (List<?>) slice.getClass().getMethod("getList").invoke(slice);
        JSONArray out = new JSONArray();
        for (Object t : tasks) {
            int type = intField(t, "topActivityType", TYPE_STANDARD);
            if (type != TYPE_STANDARD && type != TYPE_UNDEFINED) continue; // niente home, recenti, assistente
            ComponentName c = (ComponentName) field(t, "baseActivity");
            if (c == null) c = (ComponentName) field(t, "realActivity");
            if (c == null) {
                Intent i = (Intent) field(t, "baseIntent");
                c = i == null ? null : i.getComponent();
            }
            if (c == null) continue;
            out.put(new JSONObject()
                    .put("taskId", intField(t, "taskId", -1))
                    .put("pkg", c.getPackageName())
                    .put("activity", c.getClassName())
                    .put("lastActive", longField(t, "lastActiveTime"))
                    .put("running", boolField(t, "isRunning")));
        }
        return out;
    }

    // ------------------------------------------------------------------ anteprima, apri, chiudi

    /** JPEG in base64: dal vivo se Android ce l'ha in memoria, altrimenti quella che salva su disco. */
    private static String snapshot(int taskId) {
        byte[] jpeg = null;
        try {
            Method m = methodNamed("getTaskSnapshot");
            Object snap = m.getParameterCount() >= 3 ? m.invoke(atm, taskId, true, false) : m.invoke(atm, taskId, true);
            if (snap != null) {
                HardwareBuffer hb = (HardwareBuffer) snap.getClass().getMethod("getHardwareBuffer").invoke(snap);
                Bitmap hw = Bitmap.wrapHardwareBuffer(hb, null);
                if (hw != null) {
                    Bitmap sw = hw.copy(Bitmap.Config.ARGB_8888, false);
                    // per un riquadro piccolo bastano 300 px di larghezza
                    if (sw.getWidth() > 300) sw = Bitmap.createScaledBitmap(sw, 300, Math.max(1, sw.getHeight() * 300 / sw.getWidth()), true);
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    sw.compress(Bitmap.CompressFormat.JPEG, 70, bo);
                    jpeg = bo.toByteArray();
                }
            }
        } catch (Throwable ignored) {
        }
        if (jpeg == null) {
            File f = new File("/data/system_ce/0/snapshots/" + taskId + "_reduced.jpg");
            if (f.isFile() && f.length() < 3_000_000) jpeg = read(f);
        }
        return jpeg == null ? "" : Base64.encodeToString(jpeg, Base64.NO_WRAP);
    }

    private static boolean open(int taskId) throws Exception {
        Object r = method("startActivityFromRecents", 2).invoke(atm, taskId, null);
        return !(r instanceof Integer) || (Integer) r >= 0;
    }

    private static boolean close(int taskId) throws Exception {
        Object r = method("removeTask", 1).invoke(atm, taskId);
        return !(r instanceof Boolean) || (Boolean) r;
    }

    // ------------------------------------------------------------------ al posto del carosello di Android

    /**
     * Ripiego se lo swipe non l'ha preso BottomSwipe: Android avvisa a ogni cambio delle app in primo piano. Se dopo
     * 300 ms davanti c'è ancora la schermata delle recenti di Trebuchet, si torna al cockpit al suo posto. I 300 ms evitano di
     * intervenire durante lo swipe veloce verso la home, che passa un attimo da quella schermata.
     */
    private static void watchOverview() throws Exception {
        Object listener = new android.app.TaskStackListener() {
            @Override
            public void onTaskStackChanged() {
                if (debug) System.out.println("evento: cambio delle app");
                if (replaceOverview || debug) timer.schedule(RecentsHelper::replaceIfOverview, 300, java.util.concurrent.TimeUnit.MILLISECONDS);
            }
        };
        method("registerTaskStackListener", 1).invoke(atm, listener);
    }

    private static void replaceIfOverview() {
        try {
            Object info = methodNamed("getFocusedRootTaskInfo").invoke(atm);
            if (info == null) return;
            ComponentName top = (ComponentName) field(info, "topActivity");
            boolean overview = intField(info, "topActivityType", 0) == TYPE_RECENTS
                    || (top != null && !top.getPackageName().equals(CELL) && top.getClassName().endsWith("RecentsActivity"));
            if (debug) System.out.println("  davanti: " + top + " tipo=" + intField(info, "topActivityType", -1) + " → carosello=" + overview);
            if (!overview || System.currentTimeMillis() - lastLaunch < 1500) return;
            lastLaunch = System.currentTimeMillis();
            Process p = openCockpit();
            if (debug && p != null) {
                String out = new BufferedReader(new InputStreamReader(p.getErrorStream())).readLine();
                System.out.println("  torno al cockpit: uscita=" + p.waitFor() + (out != null ? " errore=" + out : ""));
            }
        } catch (Throwable t) {
            if (debug) System.out.println("  errore: " + t);
        }
    }

    /** Swipe su dal bordo basso: si torna al cockpit (niente elenco delle app, niente cambio d'app). */
    private static void swipeUp() {
        lastLaunch = System.currentTimeMillis(); // il ripiego sul carosello non deve aprire una seconda volta
        openCockpit();
    }

    private static Process openCockpit() {
        try {
            return Runtime.getRuntime().exec(new String[] {"/system/bin/am", "start", "-n", CELL + "/.MainActivity", "--ez", "swipeUp", "true"});
        } catch (IOException e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ riflessione (API nascoste)

    private static Method method(String name, int params) throws NoSuchMethodException {
        for (Method m : atm.getClass().getMethods()) if (m.getName().equals(name) && m.getParameterCount() == params) return m;
        throw new NoSuchMethodException(name);
    }

    private static Method methodNamed(String name) throws NoSuchMethodException {
        for (Method m : atm.getClass().getMethods()) if (m.getName().equals(name)) return m;
        throw new NoSuchMethodException(name);
    }

    private static Object field(Object o, String name) {
        for (Class<?> c = o.getClass(); c != null; c = c.getSuperclass()) {
            try {
                Field f = c.getDeclaredField(name);
                f.setAccessible(true);
                return f.get(o);
            } catch (Throwable ignored) {
            }
        }
        return null;
    }

    private static int intField(Object o, String name, int fallback) {
        Object v = field(o, name);
        return v instanceof Integer ? (Integer) v : fallback;
    }

    private static long longField(Object o, String name) {
        Object v = field(o, name);
        return v instanceof Long ? (Long) v : 0L;
    }

    private static boolean boolField(Object o, String name) {
        Object v = field(o, name);
        return v instanceof Boolean && (Boolean) v;
    }

    private static byte[] read(File f) {
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) bo.write(buf, 0, n);
            return bo.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }
}
