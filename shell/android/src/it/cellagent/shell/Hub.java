package it.cellagent.shell;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.webkit.CookieManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Dove sta l'hub del Mac e come parlargli. Si collega una volta con un codice (SetupActivity): l'hub risponde con la
 * credenziale di questo telefono, che sta nelle preferenze private dell'app. La usano le chiamate native (Bearer) e,
 * come cookie che la pagina non può leggere, la WebView.
 */
final class Hub {
    private Hub() {
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("shell", Context.MODE_PRIVATE);
    }

    /** L'indirizzo dell'hub, per esempio http://100.x.y.z:8787; "" se non è ancora collegato. */
    static String base(Context c) {
        return prefs(c).getString("hub", "");
    }

    private static String token(Context c) {
        return prefs(c).getString("token", "");
    }

    static boolean ready(Context c) {
        return !base(c).isEmpty() && !token(c).isEmpty();
    }

    /**
     * Un indirizzo a cui dare la credenziale: https, oppure http dove la rete è già cifrata (Tailscale, il cavo). L'http
     * sulla rete di casa passa solo se l'hub è stato aperto apposta (HUB_LAN=1), altrimenti è lui a rifiutare.
     */
    static String clean(String typed) {
        String s = typed == null ? "" : typed.trim().replaceAll("/+$", "");
        if (!s.contains("://")) s = "http://" + s;
        Uri u = Uri.parse(s);
        String host = u.getHost();
        if (host == null || host.isEmpty()) return null;
        boolean here = host.equals("localhost") || host.matches("127\\..*");
        boolean inside = here || host.matches("(10|192\\.168|172\\.(1[6-9]|2\\d|3[01])|100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7]))\\..*") || host.endsWith(".ts.net");
        if (!"https".equals(u.getScheme()) && !("http".equals(u.getScheme()) && inside)) return null;
        int port = u.getPort() > 0 ? u.getPort() : "https".equals(u.getScheme()) ? 8443 : 8787;
        return u.getScheme() + "://" + host + ":" + port;
    }

    /** Scambia il codice con la credenziale di questo telefono. null se va bene, altrimenti cosa non va. */
    static String pair(Context c, String address, String code) {
        String base = clean(address);
        if (base == null) return "Indirizzo non valido. Copialo da \"cell pair\" sul Mac.";
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL(base + "/api/pair").openConnection();
            conn.setRequestProperty("X-Cell-Client", "android");
            String body = new JSONObject().put("code", code).put("name", Build.MODEL).toString();
            int status = send(conn, body);
            if (status != 200) return error(conn, status);
            String token = new JSONObject(read(conn.getInputStream())).getString("token");
            // indirizzo e credenziale insieme: una non va mai a un Mac che non è il suo
            prefs(c).edit().clear().putString("hub", base).putString("token", token).apply();
            return null;
        } catch (Exception e) {
            return "Il Mac non risponde a " + base + ". Tailscale è acceso su tutti e due?";
        }
    }

    /** Mette la credenziale nei cookie della WebView, solo per l'hub. */
    static void signIn(Context c) {
        if (!ready(c)) return;
        boolean https = base(c).startsWith("https:");
        CookieManager.getInstance().setCookie(base(c) + "/", (https ? "__Host-cell=" : "cell=") + token(c)
                + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000" + (https ? "; Secure" : ""));
        CookieManager.getInstance().flush();
    }

    static HttpURLConnection open(Context c, String path) throws Exception {
        if (!ready(c)) throw new Exception("non collegato");
        HttpURLConnection conn = (HttpURLConnection) new URL(base(c) + path).openConnection();
        conn.setInstanceFollowRedirects(false); // la credenziale non segue nessuno altrove
        conn.setRequestProperty("Authorization", "Bearer " + token(c));
        return conn;
    }

    /** POST JSON; restituisce null se va bene, altrimenti il messaggio d'errore dell'hub. */
    static String post(Context c, String path, String json) {
        try {
            HttpURLConnection conn = open(c, path);
            int code = send(conn, json);
            return code >= 200 && code < 300 ? null : error(conn, code);
        } catch (Exception e) {
            return ready(c) ? "Mac non raggiungibile" : "Cell non è ancora collegato al Mac";
        }
    }

    private static int send(HttpURLConnection conn, String json) throws Exception {
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(30000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json");
        try (OutputStream out = conn.getOutputStream()) {
            out.write(json.getBytes(StandardCharsets.UTF_8));
        }
        return conn.getResponseCode();
    }

    private static String error(HttpURLConnection conn, int code) throws Exception {
        InputStream err = conn.getErrorStream();
        String msg = "";
        try {
            msg = new JSONObject(err == null ? "{}" : read(err)).optString("error");
        } catch (org.json.JSONException ignored) {
        }
        return msg.isEmpty() ? "HTTP " + code : msg;
    }

    static String read(InputStream in) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        int n;
        while ((n = in.read(b)) > 0) buf.write(b, 0, n);
        return buf.toString("UTF-8");
    }
}
