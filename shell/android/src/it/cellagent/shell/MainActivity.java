package it.cellagent.shell;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.IOException;
import java.io.InputStream;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/**
 * La home del telefono: una WebView a tutto schermo che carica l'interfaccia React dall'hub sul Mac. Se il Mac non
 * risponde si usa la copia compilata dentro l'APK (assets/web) finché non torna. Finché il telefono non è collegato a un
 * Mac, o per cambiare Mac, c'è SetupActivity.
 *
 * Questa activity si apre da fuori (è la home), quindi non accetta indirizzi da nessuno: un'altra app potrebbe farle
 * caricare una sua pagina col ponte CellNative.
 */
public class MainActivity extends Activity {
    // La copia inclusa nell'APK si serve da un'origine https finta (vedi shouldInterceptRequest):
    // da file:// i moduli ES di Vite non si caricano per via del CORS
    static final String BUNDLED_HOST = "cell.local";
    static final String BUNDLED_URL = "https://" + BUNDLED_HOST + "/index.html";

    private WebView web;
    private Bridge bridge;
    private boolean usingBundled = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);

        // Tutto lo schermo è nostro: la barra di stato la disegna l'interfaccia React
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().getAttributes().layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        getWindow().setBackgroundDrawable(null);

        WebView.setWebContentsDebuggingEnabled(Hub.prefs(this).getBoolean("debug", false)); // SetupActivity --ez debug true
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);

        bridge = new Bridge(this, web);
        web.addJavascriptInterface(bridge, "CellNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                // Mac non raggiungibile: si passa alla copia inclusa nell'APK
                if (req.isForMainFrame() && !usingBundled) {
                    usingBundled = true;
                    view.loadUrl(BUNDLED_URL);
                    scheduleRetry(); // appena il Mac risponde si torna alla versione vera
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!BUNDLED_HOST.equals(u.getHost())) return null;
                String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
                try {
                    InputStream in = getAssets().open("web" + path);
                    return new WebResourceResponse(mime(path), "utf-8", in);
                } catch (IOException e) {
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                // Il ponte nativo resta solo alle nostre pagine: i link esterni vanno al browser
                // (anche la porta conta: sulle altre porte del Mac ci sono i siti in anteprima)
                Uri u = req.getUrl();
                if (origin(u).equals("https://" + BUNDLED_HOST) || origin(u).equals(origin(Uri.parse(startUrl())))) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) {
                }
                return true;
            }
        });

        // <input type="file"> (allegati): il selettore di file e foto di Android
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                String[] types = params.getAcceptTypes();
                if (types != null && types.length > 0 && !types[0].isEmpty()) pick.putExtra(Intent.EXTRA_MIME_TYPES, types);
                try {
                    startActivityForResult(Intent.createChooser(pick, "Allega"), PICK_FILES);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        // La tastiera. Con setDecorFitsSystemWindows(false) adjustResize non accorcia più la finestra:
        // Android spingeva in su la pagina intera, che restava alta quanto lo schermo (spazio vuoto tra
        // composer e tastiera, intestazione fuori schermo). Qui la WebView finisce dove comincia la tastiera.
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            // Tastiera, oppure la barra a tre tasti se un giorno si torna a quella (coi gesti è alta 0)
            v.setPadding(0, 0, 0, Math.max(insets.getInsets(WindowInsets.Type.ime()).bottom,
                    insets.getInsets(WindowInsets.Type.navigationBars()).bottom));
            return insets;
        });
        setContentView(root);
        hideSystemBars();
        if (Hub.ready(this)) {
            Hub.signIn(this);
            web.loadUrl(startUrl() + sessionHash(getIntent()));
        } else {
            // sotto c'è la copia nell'APK: anche senza Mac il telefono resta usabile (le app si aprono da lì)
            web.loadUrl(BUNDLED_URL);
            startActivity(new Intent(this, SetupActivity.class));
        }

        // Notifiche: permesso (Android 13+) e servizio sempre collegato all'hub
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        Watcher.start(this);
    }

    private static final int PICK_FILES = 42;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILES || fileCallback == null) return;
        Uri[] uris = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                uris = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(uris);
        fileCallback = null;
    }

    /** Tocco su una notifica: si apre direttamente la sessione (#/s/<id>). */
    private static String sessionHash(Intent intent) {
        String id = intent == null ? null : intent.getStringExtra(Watcher.EXTRA_SESSION);
        return id != null && id.matches("[\\w-]+") ? "#/s/" + id : "";
    }

    private static String mime(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    /** L'interfaccia: dall'hub, oppure da Vite in sviluppo (SetupActivity, solo localhost). */
    private String startUrl() {
        String dev = Hub.prefs(this).getString("dev", "");
        return dev.isEmpty() ? Hub.base(this) + "/" : dev;
    }

    private static String origin(Uri u) {
        int port = u.getPort() > 0 ? u.getPort() : "https".equals(u.getScheme()) ? 443 : 80;
        return u.getScheme() + "://" + u.getHost() + (u.getHost() != null && u.getHost().equals(BUNDLED_HOST) ? "" : ":" + port);
    }

    private void hideSystemBars() {
        WindowInsetsController c = getWindow().getInsetsController();
        if (c == null) return;
        // Si nasconde solo la barra di stato (l'ora e la batteria le disegna l'interfaccia React).
        // Quella di navigazione no: nascosta, servirebbero due swipe per tornare alla home e la barra spunterebbe
        // sopra il composer.
        c.hide(WindowInsets.Type.statusBars());
        c.show(WindowInsets.Type.navigationBars());
        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getBooleanExtra("swipeUp", false)) {
            // swipe dal basso (l'aiutante root lo prende al posto di Android): si torna al cockpit, lista delle sessioni
            bridge.emit("home", "{}");
            return;
        }
        String hash = sessionHash(intent);
        if (intent.hasExtra(SetupActivity.RELOAD)) {
            // appena collegato, o ricarica chiesta da SetupActivity: al peggio un'altra app fa ricaricare la nostra pagina
            WebView.setWebContentsDebuggingEnabled(Hub.prefs(this).getBoolean("debug", false));
            usingBundled = false;
            Hub.signIn(this);
            if (Hub.ready(this)) web.loadUrl(startUrl() + hash);
        } else if (!hash.isEmpty()) {
            web.evaluateJavascript("location.hash=" + org.json.JSONObject.quote(hash), null);
        } else {
            bridge.emit("home", "{}"); // gesto Home (da un'altra app o dal cockpit): lista delle sessioni
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        bridge.emit("back", "{}"); // decide l'interfaccia: la home non si chiude mai
    }

    // ------------------------------------------------------------------ ritorno dalla copia di riserva

    private final android.os.Handler retry = new android.os.Handler(android.os.Looper.getMainLooper());
    private boolean probing;

    /**
     * Sulla copia inclusa nell'APK l'interfaccia non può parlare con l'hub: si riprova a raggiungere il Mac ogni 15 s
     * (e a ogni ritorno in primo piano) e, appena risponde, si ricarica la versione vera. Prima restava bloccata lì
     * anche col Mac di nuovo raggiungibile.
     */
    private void scheduleRetry() {
        retry.removeCallbacksAndMessages(null);
        retry.postDelayed(this::probeHub, 15_000);
    }

    private void probeHub() {
        if (!usingBundled || probing) return;
        probing = true;
        new Thread(() -> {
            boolean up = false;
            try {
                java.net.HttpURLConnection c = Hub.open(this, "/api/health");
                c.setConnectTimeout(4000);
                c.setReadTimeout(4000);
                up = c.getResponseCode() > 0; // qualunque risposta HTTP: l'hub c'è
                c.disconnect();
            } catch (Exception ignored) {
            }
            boolean reachable = up;
            runOnUiThread(() -> {
                probing = false;
                if (!usingBundled) return;
                if (reachable) {
                    usingBundled = false;
                    String u = web.getUrl();
                    int i = u == null ? -1 : u.indexOf('#');
                    web.loadUrl(startUrl() + (i >= 0 ? u.substring(i) : ""));
                } else scheduleRetry();
            });
        }, "hub-probe").start();
    }

    /** L'aiutante root (app aperte e swipe dal basso) riparte da solo se serve, ma solo col root già concesso. */
    private void ensureHelper() {
        if (!Recents.rootOk(this)) return;
        new Thread(() -> {
            try {
                Recents.config(this, null);
            } catch (Exception ignored) {
            }
        }, "recents-start").start();
    }

    /** Cell è visibile (fra onStart e onStop): serve a capire da dove arriva il gesto Home. */
    private boolean visible;

    @Override
    protected void onStart() {
        super.onStart();
        visible = true;
    }

    @Override
    protected void onStop() {
        visible = false;
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideSystemBars();
        bridge.emit("resume", "{}");
        if (usingBundled) probeHub(); // riaprendo il cockpit si riprova subito
        ensureHelper();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
            // solo adesso Android ci lascia vedere gli appunti: la pagina decide se proporre "Invia al Mac"
            bridge.emit("clipFocus", Clip.info(this));
        }
    }

    @Override
    protected void onDestroy() {
        bridge.close();
        web.destroy();
        super.onDestroy();
    }
}
