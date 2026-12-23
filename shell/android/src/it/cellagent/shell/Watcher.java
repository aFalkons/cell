package it.cellagent.shell;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;

/**
 * Servizio sempre attivo: resta collegato allo stream dell'hub (/api/stream?notify=1) e trasforma gli
 * eventi in notifiche. Le notifiche arrivano già pronte dall'hub (hub/notify.ts): titolo, testo,
 * pulsanti con la richiesta da fare. Qui c'è solo il trasporto e la presentazione.
 */
public class Watcher extends Service {
    static final String CH_WAITING = "attesa";
    static final String CH_DONE = "finite";
    static final String CH_SERVICE = "servizio";
    static final String CH_QUIET = "silenziose";
    static final int ONGOING_ID = 1;
    static final String EXTRA_SESSION = "session";

    private volatile boolean running;
    private Thread thread;
    private volatile HttpURLConnection conn;

    static void start(Context c) {
        c.startForegroundService(new Intent(c, Watcher.class));
    }

    static void restart(Context c) {
        c.stopService(new Intent(c, Watcher.class));
        start(c);
    }

    static int idFor(String sessionId) {
        return 1000 + (sessionId.hashCode() & 0x7ffffff);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel waiting = new NotificationChannel(CH_WAITING, "Ti aspettano", NotificationManager.IMPORTANCE_HIGH);
        waiting.setDescription("Domande, permessi e sessioni che aspettano una risposta");
        waiting.enableVibration(true);
        waiting.setVibrationPattern(new long[]{0, 180, 120, 180});
        nm.createNotificationChannel(waiting);
        NotificationChannel done = new NotificationChannel(CH_DONE, "Hanno finito", NotificationManager.IMPORTANCE_DEFAULT);
        done.setDescription("Sessioni che hanno finito il turno");
        nm.createNotificationChannel(done);
        NotificationChannel quiet = new NotificationChannel(CH_QUIET, "Silenziose", NotificationManager.IMPORTANCE_LOW);
        quiet.setDescription("Cose già in attesa all'avvio ed esiti delle risposte");
        nm.createNotificationChannel(quiet);
        NotificationChannel service = new NotificationChannel(CH_SERVICE, "Collegamento al Mac", NotificationManager.IMPORTANCE_MIN);
        service.setShowBadge(false);
        nm.createNotificationChannel(service);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(ONGOING_ID, ongoing("Mi collego al Mac…"), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        shown = null; // la notifica ora dice "Mi collego": il prossimo stato va riscritto
        if (!running) {
            running = true;
            thread = new Thread(this::loop, "cell-watcher");
            thread.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        HttpURLConnection c = conn;
        if (c != null) c.disconnect();
        if (thread != null) thread.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ------------------------------------------------------------------ stream

    private void loop() {
        long backoff = 2000;
        while (running) {
            try {
                HttpURLConnection c = Hub.open(this, "/api/stream?notify=1");
                conn = c;
                c.setRequestProperty("Accept", "text/event-stream");
                c.setConnectTimeout(10000);
                c.setReadTimeout(70000); // l'hub manda un battito ogni 25 s
                if (c.getResponseCode() == 401) throw new SecurityException();
                if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
                backoff = 2000;
                String event = null;
                StringBuilder data = new StringBuilder();
                String line;
                while (running && (line = r.readLine()) != null) {
                    if (line.isEmpty()) {
                        if (event != null) dispatch(event, data.toString());
                        event = null;
                        data.setLength(0);
                    } else if (line.startsWith("event:")) {
                        event = line.substring(6).trim();
                    } else if (line.startsWith("data:")) {
                        data.append(line.substring(5).trim());
                    }
                }
            } catch (SecurityException e) {
                if (running) update("Da ricollegare al Mac: apri Cell");
            } catch (Exception e) {
                if (running) update(Hub.ready(this) ? "Mac non raggiungibile · riprovo" : "Da collegare al Mac: apri Cell");
            }
            if (!running) break;
            try {
                Thread.sleep(backoff);
            } catch (InterruptedException ignored) {
                break;
            }
            backoff = Math.min(backoff * 2, 30000);
        }
    }

    private void dispatch(String event, String data) {
        try {
            switch (event) {
                case "counts": {
                    JSONObject o = new JSONObject(data);
                    int waiting = o.optInt("needsYou"), working = o.optInt("working");
                    String text = waiting == 0 && working == 0 ? "Collegato al Mac" : waiting + " ti aspettano · " + working + " al lavoro";
                    update(text);
                    break;
                }
                case "notify":
                    show(new JSONObject(data));
                    break;
                case "clear":
                    getSystemService(NotificationManager.class).cancel(idFor(new JSONObject(data).getString("sessionId")));
                    break;
                case "clipboard":
                    // appunti condivisi: quello che copi sul Mac finisce negli appunti del telefono (hub/clipboard.ts)
                    Clip.fromMac(this, new JSONObject(data).getString("text"));
                    break;
            }
        } catch (Exception ignored) {
        }
    }

    // ------------------------------------------------------------------ notifiche

    /** Testo della notifica fissa: si riscrive solo se cambia (l'hub manda i conteggi ogni pochi secondi). */
    private volatile String shown;

    private void update(String text) {
        if (text.equals(shown)) return;
        shown = text;
        getSystemService(NotificationManager.class).notify(ONGOING_ID, ongoing(text));
    }

    private PendingIntent openApp(String sessionId) {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (sessionId != null) i.putExtra(EXTRA_SESSION, sessionId);
        int code = sessionId == null ? 0 : idFor(sessionId);
        return PendingIntent.getActivity(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification ongoing(String text) {
        return new Notification.Builder(this, CH_SERVICE)
                .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
                .setContentTitle("Cell")
                .setContentText(text)
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(openApp(null))
                .build();
    }

    private void show(JSONObject n) throws Exception {
        String sessionId = n.getString("sessionId");
        int id = idFor(sessionId);
        String kind = n.optString("kind");
        String body = n.optString("body");
        boolean silent = n.optBoolean("silent");
        Notification.Builder b = new Notification.Builder(this, silent ? CH_QUIET : "done".equals(kind) ? CH_DONE : CH_WAITING)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(n.optString("title"))
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(openApp(sessionId))
                .setAutoCancel(true)
                .setCategory("question".equals(kind) || "approval".equals(kind) ? Notification.CATEGORY_MESSAGE : Notification.CATEGORY_STATUS)
                .setOnlyAlertOnce(true);

        JSONArray actions = n.optJSONArray("actions");
        for (int i = 0; actions != null && i < actions.length() && i < 3; i++) {
            JSONObject a = actions.getJSONObject(i);
            Intent it = ActionReceiver.intent(this, sessionId, a.getString("path"), a.get("body").toString(), a.getString("label"));
            PendingIntent pi = PendingIntent.getBroadcast(this, id * 8 + i, it, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            b.addAction(new Notification.Action.Builder(null, a.getString("label"), pi).build());
        }
        JSONObject reply = n.optJSONObject("reply");
        if (reply != null && (actions == null || actions.length() < 3)) {
            RemoteInput input = new RemoteInput.Builder(ActionReceiver.KEY_TEXT).setLabel("Scrivi all'agente").build();
            Intent it = ActionReceiver.intent(this, sessionId, reply.getString("path"), null, "Inviato");
            PendingIntent pi = PendingIntent.getBroadcast(this, id * 8 + 7, it, PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            b.addAction(new Notification.Action.Builder(null, reply.optString("label", "Rispondi"), pi).addRemoteInput(input).build());
        }
        getSystemService(NotificationManager.class).notify(id, b.build());
    }
}
