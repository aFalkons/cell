package it.cellagent.shell;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

import org.json.JSONObject;

/**
 * Un pulsante (o una risposta scritta) di una notifica: fa la richiesta preparata dall'hub e
 * aggiorna la notifica con l'esito.
 */
public class ActionReceiver extends BroadcastReceiver {
    static final String KEY_TEXT = "text";

    static Intent intent(Context c, String sessionId, String path, String body, String label) {
        return new Intent(c, ActionReceiver.class)
                .setAction("it.cellagent.shell.ACTION." + sessionId + "." + label) // azioni diverse, intent diversi
                .putExtra("session", sessionId)
                .putExtra("path", path)
                .putExtra("body", body)
                .putExtra("label", label);
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        final PendingResult pending = goAsync();
        final String sessionId = intent.getStringExtra("session");
        final String path = intent.getStringExtra("path");
        final String label = intent.getStringExtra("label");
        String body = intent.getStringExtra("body");
        Bundle typed = RemoteInput.getResultsFromIntent(intent);
        if (body == null && typed != null) {
            CharSequence text = typed.getCharSequence(KEY_TEXT);
            try {
                body = new JSONObject().put("text", text == null ? "" : text.toString()).toString();
            } catch (Exception e) {
                body = "{}";
            }
        }
        final String json = body;
        new Thread(() -> {
            String error = Hub.post(ctx, path, json);
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            int id = Watcher.idFor(sessionId);
            Notification.Builder b = new Notification.Builder(ctx, Watcher.CH_QUIET)
                    .setSmallIcon(android.R.drawable.stat_notify_chat)
                    .setAutoCancel(true)
                    .setContentTitle(error == null ? label + " ✓" : "Non inviato")
                    .setContentText(error == null ? "Fatto" : error);
            nm.notify(id, b.build());
            if (error == null) {
                try {
                    Thread.sleep(2500);
                } catch (InterruptedException ignored) {
                }
                nm.cancel(id);
            }
            pending.finish();
        }).start();
    }
}
