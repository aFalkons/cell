package it.cellagent.shell;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Process;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;

/**
 * Parla con RecentsHelper (l'aiutante root). Se non risponde lo avvia con `su`. Da Magisk 31.1 non c'è più la
 * richiesta "Consenti?": il root a Cell si dà prima, in Magisk → Superuser → + → Cell. Si collega solo a un
 * aiutante che gira come root (uid 0).
 */
final class Recents {
    private Recents() {
    }

    private static android.content.SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("recents", Context.MODE_PRIVATE);
    }

    /** Il root per Cell è già stato concesso almeno una volta (allora l'aiutante si può avviare senza chiedere). */
    static boolean rootOk(Context c) {
        return prefs(c).getBoolean("rootOk", false);
    }

    /** Stato senza avviare niente (e quindi senza far comparire la richiesta di Magisk). */
    static JSONObject status(Context c) throws Exception {
        return new JSONObject().put("rootOk", rootOk(c)).put("replaceOverview", prefs(c).getBoolean("replaceOverview", true));
    }

    /** Accende o spegne la sostituzione del carosello di Android; resta salvata e va all'aiutante a ogni avvio. */
    static JSONObject config(Context c, Boolean replaceOverview) throws Exception {
        if (replaceOverview != null) prefs(c).edit().putBoolean("replaceOverview", replaceOverview).apply();
        return call(c, new JSONObject().put("cmd", "config").put("replaceOverview", prefs(c).getBoolean("replaceOverview", true)));
    }

    static synchronized JSONObject call(Context c, JSONObject req) throws Exception {
        try {
            JSONObject r = send(req);
            prefs(c).edit().putBoolean("rootOk", true).apply();
            return r;
        } catch (IOException first) {
            start(c); // senza permesso in Magisk lancia subito NO_ROOT
            IOException last = first;
            // l'aiutante ci mette un paio di secondi a partire (app_process)
            for (int i = 0; i < 60; i++) {
                Thread.sleep(250);
                try {
                    JSONObject r = send(req);
                    prefs(c).edit().putBoolean("rootOk", true).apply();
                    pushConfig(c); // aiutante appena partito: riceve la scelta salvata
                    return r;
                } catch (IOException e) {
                    last = e;
                }
            }
            throw new IOException("L'aiutante root non è partito", last);
        }
    }

    /** L'elenco con il nome di ogni app (il nome lo sa l'app, non l'aiutante). */
    static JSONObject list(Context c) throws Exception {
        JSONObject r = call(c, new JSONObject().put("cmd", "list"));
        JSONArray tasks = r.optJSONArray("tasks");
        if (tasks == null) return r;
        PackageManager pm = c.getPackageManager();
        String self = c.getPackageName();
        JSONArray out = new JSONArray();
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.getJSONObject(i);
            String pkg = t.optString("pkg");
            if (pkg.equals(self)) continue; // il cockpit ha il suo riquadro
            String label = pkg;
            try {
                ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
                label = String.valueOf(pm.getApplicationLabel(ai));
            } catch (Exception ignored) {
            }
            out.put(t.put("label", label));
        }
        return new JSONObject().put("tasks", out);
    }

    private static void pushConfig(Context c) {
        try {
            send(new JSONObject().put("cmd", "config").put("replaceOverview", prefs(c).getBoolean("replaceOverview", true)));
        } catch (Exception ignored) {
        }
    }

    private static JSONObject send(JSONObject req) throws Exception {
        LocalSocket s = new LocalSocket();
        try {
            s.connect(new LocalSocketAddress(RecentsHelper.SOCKET, LocalSocketAddress.Namespace.ABSTRACT));
            s.setSoTimeout(10_000);
            if (s.getPeerCredentials().getUid() != 0) throw new IOException("non è l'aiutante di Cell");
            OutputStream os = s.getOutputStream();
            os.write((req.toString() + "\n").getBytes("UTF-8"));
            os.flush();
            String line = new BufferedReader(new InputStreamReader(s.getInputStream(), "UTF-8")).readLine();
            if (line == null) throw new IOException("nessuna risposta");
            JSONObject r = new JSONObject(line);
            // l'aiutante era della versione prima: si è chiuso, se ne avvia uno nuovo (IOException → start e riprova)
            if ("aggiornato".equals(r.optString("error"))) throw new IOException("aiutante aggiornato");
            if (r.has("error")) throw new IllegalStateException(r.getString("error"));
            return r;
        } finally {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
    }

    private static void start(Context c) throws IOException {
        String apk = c.getApplicationInfo().sourceDir;
        String cmd = "CLASSPATH=" + apk + " nohup app_process /system/bin " + RecentsHelper.class.getName() + " "
                + Process.myUid() + " " + apk + " </dev/null >/dev/null 2>&1 &";
        java.lang.Process p = new ProcessBuilder("su", "-c", cmd).redirectErrorStream(true).start();
        p.getOutputStream().close();
        // Magisk 31.1 non chiede più niente: se Cell non è già nella scheda Superuser, su esce subito con errore
        try {
            if (p.waitFor(8, java.util.concurrent.TimeUnit.SECONDS) && p.exitValue() != 0)
                throw new IOException(NO_ROOT);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    static final String NO_ROOT = "Magisk non ha dato il root a Cell";
}
