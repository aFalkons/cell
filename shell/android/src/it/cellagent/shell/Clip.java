package it.cellagent.shell;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;

import org.json.JSONObject;

/**
 * Appunti condivisi col Mac (hub/clipboard.ts), lato telefono.
 *  - Mac → telefono: Watcher riceve l'evento "clipboard" e lo mette negli appunti con l'etichetta "cell:mac".
 *    Scrivere gli appunti da un servizio è permesso da Android; è leggerli che è limitato.
 *  - Telefono → Mac: Android 10+ fa leggere gli appunti solo all'app che ha il focus. Siamo il launcher: ogni volta
 *    che torni sulla Plancia la pagina riceve "clipFocus" con la descrizione (non il testo) e, se è nuova, propone
 *    "Invia al Mac"; il testo si legge solo se lo tocchi. Ciò che arriva dal Mac o è segnato come sensibile non riparte.
 */
final class Clip {
    static final String FROM_MAC = "cell:mac";

    private Clip() {
    }

    static void fromMac(Context c, String text) {
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                c.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText(FROM_MAC, text));
            } catch (Exception ignored) {
            }
        });
    }

    /** Cosa c'è negli appunti, senza leggere il testo: quando, da dove, se è sensibile. "{}" se non si può sapere. */
    static String info(Context c) {
        JSONObject o = new JSONObject();
        try {
            ClipboardManager cm = c.getSystemService(ClipboardManager.class);
            ClipDescription d = cm.getPrimaryClipDescription();
            if (d == null) return "{}";
            PersistableBundle extras = d.getExtras();
            boolean sensitive = extras != null && extras.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE, false);
            CharSequence label = d.getLabel();
            o.put("ts", d.getTimestamp())
                    .put("fromMac", label != null && FROM_MAC.contentEquals(label))
                    .put("sensitive", sensitive)
                    .put("text", d.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) || d.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML));
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    /** Il testo degli appunti, solo testo semplice (mai coerceToText: per un URI aprirebbe un file). "" se non c'è. */
    static String text(Context c) {
        try {
            ClipboardManager cm = c.getSystemService(ClipboardManager.class);
            ClipData clip = cm.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return "";
            ClipDescription d = clip.getDescription();
            PersistableBundle extras = d.getExtras();
            if (extras != null && extras.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE, false)) return "";
            CharSequence t = clip.getItemAt(0).getText();
            return t == null ? "" : t.toString();
        } catch (Exception e) {
            return "";
        }
    }
}
