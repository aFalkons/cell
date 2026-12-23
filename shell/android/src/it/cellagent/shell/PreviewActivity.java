package it.cellagent.shell;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowInsets;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Anteprima web di un server del Mac (passa dal proxy dell'hub).
 * È una WebView a parte, SENZA il ponte CellNative: nella WebView principale il ponte finisce in ogni
 * frame, anche negli iframe, e un sito in anteprima (o uno script di terzi che carica) potrebbe usare
 * microfono e app. I cookie sono condivisi con la WebView principale, quindi l'accesso all'hub vale anche qui.
 */
public class PreviewActivity extends Activity {
    static final String EXTRA_URL = "url";
    static final String EXTRA_TITLE = "title";

    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        String url = getIntent().getStringExtra(EXTRA_URL);
        if (url == null) {
            finish();
            return;
        }
        String title = getIntent().getStringExtra(EXTRA_TITLE);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.rgb(11, 13, 18));

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        TextView close = button("‹  " + (title == null ? "Anteprima" : title));
        close.setOnClickListener(v -> finish());
        TextView reload = button("↻");
        reload.setOnClickListener(v -> web.reload());
        bar.addView(close, new LinearLayout.LayoutParams(0, dp(48), 1));
        bar.addView(reload, new LinearLayout.LayoutParams(dp(56), dp(48)));
        root.addView(bar);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String scheme = req.getUrl().getScheme();
                if ("http".equals(scheme) || "https".equals(scheme)) return false;
                // mailto:, tel:, intent:… vanno alle app di sistema
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl()));
                } catch (Exception ignored) {
                }
                return true;
            }
        });
        root.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        // Barra di stato sopra, tastiera sotto
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
            Insets ime = insets.getInsets(WindowInsets.Type.ime());
            v.setPadding(0, bars.top, 0, Math.max(ime.bottom, bars.bottom));
            return insets;
        });
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        setContentView(root);
        web.loadUrl(url);
    }

    private TextView button(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        t.setGravity(Gravity.CENTER_VERTICAL | (text.length() > 2 ? Gravity.START : Gravity.CENTER));
        t.setPadding(dp(16), 0, dp(16), 0);
        t.setSingleLine(true);
        t.setClickable(true);
        t.setFocusable(true);
        TypedValue ripple = new TypedValue();
        getTheme().resolveAttribute(android.R.attr.selectableItemBackground, ripple, true);
        t.setBackgroundResource(ripple.resourceId);
        return t;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    /** Solo le anteprime dell'hub, cioè altre porte dello stesso Mac: il ponte non apre siti qualsiasi. */
    static boolean allowed(android.content.Context c, String url) {
        Uri u = Uri.parse(url);
        String scheme = u.getScheme();
        String host = u.getHost();
        if (host == null || !("http".equals(scheme) || "https".equals(scheme))) return false;
        return host.equals(Uri.parse(Hub.base(c)).getHost());
    }
}
