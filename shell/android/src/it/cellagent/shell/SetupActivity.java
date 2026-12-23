package it.cellagent.shell;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Collegare Cell al Mac: indirizzo e codice, quelli che "cell pair" scrive sul Mac. Si apre da sola finché il telefono
 * non è collegato. Dal Mac, col cavo, si può fare tutto in un comando (solo adb può: vedi il permesso DUMP nel manifest,
 * che le altre app del telefono non possono avere):
 *
 *   adb shell am start -n it.cellagent.shell/.SetupActivity --es hub http://100.x.y.z:8787 --es code ABCD2345
 *   … --es dev http://localhost:5173/     in sviluppo: carica l'interfaccia da Vite (solo localhost; "" per smettere)
 *   … --ez debug true                     permette a chrome://inspect di vedere la pagina
 *   … --ez reload true                    ricarica l'interfaccia
 */
public class SetupActivity extends Activity {
    static final String RELOAD = "it.cellagent.shell.reload";

    private EditText address, code;
    private TextView message;
    private Button button;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent i = getIntent();
        if (i.hasExtra("dev")) {
            String url = i.getStringExtra("dev");
            String host = url == null ? null : Uri.parse(url).getHost();
            boolean local = "localhost".equals(host) || "127.0.0.1".equals(host);
            Hub.prefs(this).edit().putString("dev", local ? url : "").apply();
        }
        if (i.hasExtra("debug")) Hub.prefs(this).edit().putBoolean("debug", i.getBooleanExtra("debug", false)).apply();
        if (i.hasExtra("dev") || i.hasExtra("debug") || i.hasExtra("reload")) {
            home();
            return;
        }
        build();
        address.setText(i.hasExtra("hub") ? i.getStringExtra("hub") : Hub.base(this));
        if (i.hasExtra("code")) {
            code.setText(i.getStringExtra("code"));
            connect();
        }
    }

    private void home() {
        startActivity(new Intent(this, MainActivity.class).putExtra(RELOAD, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        finish();
    }

    private void connect() {
        button.setEnabled(false);
        message.setText("Mi collego…");
        message.setTextColor(Color.rgb(154, 164, 181));
        String a = address.getText().toString(), c = code.getText().toString();
        new Thread(() -> {
            String error = Hub.pair(this, a, c);
            runOnUiThread(() -> {
                if (error == null) {
                    Hub.signIn(this);
                    Watcher.restart(this);
                    home();
                    return;
                }
                message.setText(error);
                message.setTextColor(Color.rgb(255, 155, 143));
                button.setEnabled(true);
            });
        }, "cell-pair").start();
    }

    // ------------------------------------------------------------------ la pagina

    private void build() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24), dp(48), dp(24), dp(24));
        box.addView(text("Collega Cell al Mac", 26, Color.rgb(238, 241, 246)));
        box.addView(text("Sul Mac, nel terminale, scrivi  cell pair  e copia qui l'indirizzo e il codice. Tailscale deve essere acceso su tutti e due.", 16, Color.rgb(154, 164, 181)));
        address = field("Indirizzo, per esempio http://100.x.y.z:8787", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        code = field("Codice", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        code.setFilters(new InputFilter[]{new InputFilter.AllCaps(), new InputFilter.LengthFilter(9)});
        box.addView(address, row(24));
        box.addView(code, row(12));
        button = new Button(this);
        button.setText("Collega");
        button.setAllCaps(false);
        button.setTextSize(16);
        button.setTextColor(Color.rgb(7, 9, 13));
        button.setBackground(shape(Color.rgb(238, 241, 246), 0));
        button.setOnClickListener(v -> connect());
        box.addView(button, row(16));
        message = text("", 15, Color.rgb(154, 164, 181));
        box.addView(message);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.rgb(7, 9, 13));
        scroll.setFillViewport(true);
        scroll.addView(box);
        getWindow().setDecorFitsSystemWindows(false);
        scroll.setOnApplyWindowInsetsListener((v, in) -> {
            Insets bars = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return in;
        });
        setContentView(scroll);
    }

    private TextView text(String s, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.15f);
        t.setPadding(0, 0, 0, dp(10));
        return t;
    }

    private EditText field(String hint, int type) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setInputType(type);
        e.setSingleLine(true);
        e.setTextSize(17);
        e.setTextColor(Color.rgb(238, 241, 246));
        e.setHintTextColor(Color.rgb(107, 117, 134));
        e.setPadding(dp(16), 0, dp(16), 0);
        e.setBackground(shape(Color.rgb(14, 18, 25), Color.rgb(38, 46, 59)));
        return e;
    }

    private GradientDrawable shape(int fill, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(14));
        if (stroke != 0) d.setStroke(dp(1), stroke);
        return d;
    }

    private LinearLayout.LayoutParams row(int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(54));
        p.topMargin = dp(top);
        return p;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
