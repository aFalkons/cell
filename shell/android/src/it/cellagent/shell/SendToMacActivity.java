package it.cellagent.shell;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * "Invia al Mac" nel menu di selezione del testo (accanto a Copia) e nel foglio Condividi: manda il testo negli
 * appunti del Mac (POST /api/clip). Qualsiasi app può aprirci con qualsiasi testo, che poi potresti incollare in un
 * terminale: per questo si chiede sempre conferma, con un'anteprima pulita (niente caratteri invisibili, si dice
 * quanto resta fuori) e il pulsante attivo solo dopo mezzo secondo, così un tocco destinato all'app sotto non conferma.
 */
public class SendToMacActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String text = "";
        try {
            Intent i = getIntent();
            CharSequence t = Intent.ACTION_PROCESS_TEXT.equals(i.getAction()) ? i.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT) : i.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (t != null) text = t.toString();
        } catch (Exception ignored) {
        }
        if (text.trim().isEmpty()) {
            Toast.makeText(this, "Niente testo da inviare", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }
        final String body = text;
        AlertDialog dialog = new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Invia agli appunti del Mac?")
                .setMessage(preview(body))
                .setNegativeButton("Annulla", (d, w) -> finish())
                .setPositiveButton("Invia al Mac", (d, w) -> send(body))
                .setOnCancelListener(d -> finish())
                .create();
        dialog.setOnShowListener(d -> {
            Button ok = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            ok.setFilterTouchesWhenObscured(true);
            ok.setEnabled(false);
            ok.postDelayed(() -> ok.setEnabled(true), 500);
        });
        dialog.show();
    }

    /** L'inizio del testo, ripulito, e quanto non si vede. */
    static String preview(String t) {
        String clean = t.replaceAll("[\\p{Cf}\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069]", "").replaceAll("\\s*\\n\\s*\\n+", "\n").trim();
        int max = 400;
        if (clean.length() <= max) return clean;
        int lines = clean.substring(max).split("\n").length;
        return clean.substring(0, max) + "…\n\n(altri " + (clean.length() - max) + " caratteri" + (lines > 1 ? " su " + lines + " righe" : "") + ")";
    }

    private void send(String text) {
        new Thread(() -> {
            String err;
            try {
                err = Hub.post(this, "/api/clip", new JSONObject().put("text", text).toString());
            } catch (Exception e) {
                err = e.getMessage();
            }
            final String msg = err == null ? "Negli appunti del Mac" : "Non inviato: " + err;
            runOnUiThread(() -> {
                Toast.makeText(getApplicationContext(), msg, Toast.LENGTH_SHORT).show();
                finish();
            });
        }, "cell-send-to-mac").start();
    }
}
