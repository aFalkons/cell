package it.cellagent.shell;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.LauncherActivityInfo;
import android.content.pm.LauncherApps;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Insets;
import android.graphics.drawable.Drawable;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Process;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Il ponte tra l'interfaccia React e Android: `window.CellNative` nella pagina.
 * I metodi restituiscono JSON come stringa; gli eventi arrivano come `cell:<nome>` su window.
 */
public class Bridge {
    private final Activity activity;
    private final WebView web;
    private final LauncherApps launcher;
    private final Map<String, String> iconCache = new HashMap<>();
    private final BroadcastReceiver receiver;

    Bridge(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        this.launcher = activity.getSystemService(LauncherApps.class);

        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                if (Intent.ACTION_BATTERY_CHANGED.equals(intent.getAction())) {
                    emit("battery", batteryJson(intent).toString());
                } else {
                    iconCache.clear();
                    emit("apps", "{}");
                }
            }
        };
        activity.registerReceiver(receiver, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        IntentFilter pkgs = new IntentFilter();
        pkgs.addAction(Intent.ACTION_PACKAGE_ADDED);
        pkgs.addAction(Intent.ACTION_PACKAGE_REMOVED);
        pkgs.addAction(Intent.ACTION_PACKAGE_CHANGED);
        pkgs.addDataScheme("package");
        activity.registerReceiver(receiver, pkgs);
    }

    void close() {
        recorder.cancel();
        activity.unregisterReceiver(receiver);
    }

    /** Lancia `cell:<name>` su window con detail = json. */
    void emit(String name, String json) {
        String js = "window.dispatchEvent(new CustomEvent('cell:" + name + "',{detail:" + json + "}))";
        web.post(() -> web.evaluateJavascript(js, null));
    }

    // ------------------------------------------------------------------ app

    private List<LauncherActivityInfo> launchable() {
        List<LauncherActivityInfo> out = new ArrayList<>();
        for (LauncherActivityInfo i : launcher.getActivityList(null, Process.myUserHandle())) {
            if (!i.getApplicationInfo().packageName.equals(activity.getPackageName())) out.add(i);
        }
        return out;
    }

    /** [{pkg, label, activity}] delle app che hanno un'icona nel launcher. */
    @JavascriptInterface
    public String apps() {
        JSONArray arr = new JSONArray();
        try {
            for (LauncherActivityInfo i : launchable()) {
                ComponentName c = i.getComponentName();
                arr.put(new JSONObject()
                        .put("pkg", c.getPackageName())
                        .put("activity", c.getClassName())
                        .put("label", i.getLabel().toString()));
            }
        } catch (Exception ignored) {
        }
        return arr.toString();
    }

    /** Icona dell'app come data URL PNG (192 px), in cache. */
    @JavascriptInterface
    public String icon(String pkg) {
        String cached = iconCache.get(pkg);
        if (cached != null) return cached;
        for (LauncherActivityInfo i : launchable()) {
            if (!i.getComponentName().getPackageName().equals(pkg)) continue;
            Drawable d = i.getIcon(0);
            int size = 192;
            Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            d.setBounds(0, 0, size, size);
            d.draw(new Canvas(bmp));
            ByteArrayOutputStream png = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 100, png);
            String url = "data:image/png;base64," + Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP);
            iconCache.put(pkg, url);
            return url;
        }
        return "";
    }

    @JavascriptInterface
    public boolean launch(String pkg) {
        for (LauncherActivityInfo i : launchable()) {
            if (i.getComponentName().getPackageName().equals(pkg)) {
                activity.runOnUiThread(() -> launcher.startMainActivity(i.getComponentName(), Process.myUserHandle(), null, null));
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------ app aperte (aiutante root, vedi Recents)

    /**
     * Richiesta all'aiutante delle app aperte: {"cmd":"list"} | {"cmd":"snapshot","taskId":n} | {"cmd":"open",…} |
     * {"cmd":"close",…}. Lavora in un thread a parte (la prima volta può attendere il permesso di Magisk) e risponde
     * con l'evento cell:recentsResult {id, ok, data | error}.
     */
    @JavascriptInterface
    public void recents(String requestJson, String id) {
        new Thread(() -> {
            JSONObject res = new JSONObject();
            try {
                res.put("id", id);
                JSONObject req = new JSONObject(requestJson);
                String cmd = req.optString("cmd");
                JSONObject data;
                switch (cmd) {
                    case "status": // senza avviare l'aiutante
                        data = Recents.status(activity);
                        break;
                    case "config":
                        data = Recents.config(activity, req.has("replaceOverview") ? req.getBoolean("replaceOverview") : null);
                        break;
                    case "list":
                        data = Recents.list(activity);
                        break;
                    case "snapshot":
                    case "open":
                    case "close":
                    case "ping":
                        data = Recents.call(activity, req);
                        break;
                    default:
                        throw new IllegalArgumentException("comando non ammesso");
                }
                res.put("ok", true).put("data", data);
            } catch (Throwable t) {
                try {
                    res.put("ok", false).put("error", t.getMessage() == null ? t.toString() : t.getMessage());
                } catch (Exception ignored) {
                }
            }
            emit("recentsResult", res.toString());
        }, "recents").start();
    }

    /** Anteprima web in una WebView a parte, senza ponte (vedi PreviewActivity). */
    @JavascriptInterface
    public boolean openPreview(String url, String title) {
        if (!PreviewActivity.allowed(activity, url)) return false;
        activity.runOnUiThread(() -> activity.startActivity(new Intent(activity, PreviewActivity.class)
                .putExtra(PreviewActivity.EXTRA_URL, url).putExtra(PreviewActivity.EXTRA_TITLE, title)));
        return true;
    }

    /** Il telefono è collegato a un Mac; se no la pagina propone di farlo. */
    @JavascriptInterface
    public boolean paired() {
        return Hub.ready(activity);
    }

    /** Apre la pagina per collegare il telefono al Mac (SetupActivity). */
    @JavascriptInterface
    public void setup() {
        activity.runOnUiThread(() -> activity.startActivity(new Intent(activity, SetupActivity.class)));
    }

    @JavascriptInterface
    public void openSettings() {
        activity.runOnUiThread(() -> activity.startActivity(new Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)));
    }

    // ------------------------------------------------------------------ stato

    @JavascriptInterface
    public String battery() {
        Intent i = activity.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        return i == null ? "{}" : batteryJson(i).toString();
    }

    private static JSONObject batteryJson(Intent i) {
        JSONObject o = new JSONObject();
        try {
            int level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            int status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            o.put("level", Math.round(level * 100f / scale));
            o.put("charging", status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL);
            o.put("plugged", i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0);
        } catch (Exception ignored) {
        }
        return o;
    }

    /** Aree da lasciare libere (foro della fotocamera, bordi) in px CSS. */
    @JavascriptInterface
    public String insets() {
        JSONObject o = new JSONObject();
        try {
            WindowInsets wi = activity.getWindow().getDecorView().getRootWindowInsets();
            float density = activity.getResources().getDisplayMetrics().density;
            Insets in = wi == null ? Insets.NONE
                    : wi.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            o.put("top", in.top / density).put("bottom", in.bottom / density)
                    .put("left", in.left / density).put("right", in.right / density);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    // ------------------------------------------------------------------ dettatura

    private final Recorder recorder = new Recorder();

    /** "ok" se registra; "permission" se serve il permesso del microfono (chiesto adesso); altrimenti l'errore. */
    @JavascriptInterface
    public String startRecording() {
        if (activity.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            activity.runOnUiThread(() -> activity.requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, 2));
            return "permission";
        }
        try {
            recorder.start();
            return "ok";
        } catch (Exception e) {
            return e.getMessage() == null ? "errore del microfono" : e.getMessage();
        }
    }

    /** Ferma e restituisce il WAV (16 kHz mono) in base64. */
    @JavascriptInterface
    public String stopRecording() {
        return recorder.stop();
    }

    @JavascriptInterface
    public void cancelRecording() {
        recorder.cancel();
    }

    /** Livello del microfono da 0 a 1, per l'indicatore. */
    @JavascriptInterface
    public float recordingLevel() {
        return recorder.level();
    }

    // ------------------------------------------------------------------ appunti condivisi (Clip.java)

    /** Cosa c'è negli appunti (quando, da dove, se sensibile), senza il testo. */
    @JavascriptInterface
    public String clipInfo() {
        return Clip.info(activity);
    }

    /** Il testo degli appunti: lo chiede la pagina solo quando tocchi "Invia al Mac". */
    @JavascriptInterface
    public String clipText() {
        return Clip.text(activity);
    }

    @JavascriptInterface
    public String device() {
        JSONObject o = new JSONObject();
        try {
            o.put("model", Build.MODEL).put("android", Build.VERSION.RELEASE).put("sdk", Build.VERSION.SDK_INT);
        } catch (Exception ignored) {
        }
        return o.toString();
    }
}
