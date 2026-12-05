package com.edson.samsungremote;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.RecognizerIntent;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.net.http.SslCertificate;
// A Samsung TV usa certificado autoassinado no endpoint WSS local.
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebChromeClient;
import android.util.Log;

import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewClientCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.URL;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private static final String TAG = "SamsungSmartRemote";
    private static final String PREFS = "samsung_remote_native";
    private static final String PREF_TV_IP = "tv_ip";
    private static final int REQUEST_VOICE = 7103;
    private static final String PREF_VOICE_DISCLOSURE = "voice_disclosure_accepted";
    private int pendingVoiceRequest;
    private static final String PREF_TV_MAC_PREFIX = "tv_mac:";
    private static final String PREF_CERT_PREFIX = "tv_cert_sha256:";

    private WebView webView;
    private ConnectivityManager.NetworkCallback wifiCallback;
    private boolean foreground;
    private final Handler networkHandler = new Handler(Looper.getMainLooper());
    private final Runnable updateTvWifi = () -> {
        WebView active = webView;
        if (foreground && active != null) {
            active.evaluateJavascript(
                    "if (window.tvWifiNetworkChanged) window.tvWifiNetworkChanged();", null);
        }
    };
    private SharedPreferences preferences;
    private WebViewAssetLoader assetLoader;
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private long lastUpdateCheck = -1;
    private int promptedUpdateCode;
    private TestAppUpdates.Update availableUpdate;
    private volatile String expectedTvIp = "192.168.1.4";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        preferences = getSharedPreferences(PREFS, MODE_PRIVATE);
        expectedTvIp = preferences.getString(PREF_TV_IP, "192.168.1.4");

        getWindow().setStatusBarColor(android.graphics.Color.rgb(11, 13, 18));
        getWindow().setNavigationBarColor(android.graphics.Color.rgb(11, 13, 18));

        webView = new WebView(this);
        setContentView(webView);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadsImagesAutomatically(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);

        webView.addJavascriptInterface(new RemoteBridge(), "SamsungRemoteNative");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClientCompat() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost();
                if ("https".equalsIgnoreCase(uri.getScheme())
                        && "appassets.androidplatform.net".equals(host)) return false;
                if ("https".equalsIgnoreCase(uri.getScheme())
                        && expectedTvIp.equals(host)
                        && uri.getPort() == 8002) return false;
                return true;
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handleTvCertificateError(handler, error);
            }
        });

        webView.loadUrl("https://appassets.androidplatform.net/assets/public/index.html");
        monitorTvWifiNetwork();
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        if (webView != null) {
            webView.evaluateJavascript("if (window.resumeTvConnection) window.resumeTvConnection();", null);
        }
        if (!BuildConfig.APPLICATION_ID.endsWith(".teste.atualizavel")) return;
        offerUpdateIfReady();
        long now = SystemClock.elapsedRealtime();
        if (lastUpdateCheck >= 0 && now - lastUpdateCheck < 15 * 60 * 1000L) return;
        lastUpdateCheck = now;
        updateExecutor.execute(() -> {
            try {
                TestAppUpdates.Update update = TestAppUpdates.check(BuildConfig.VERSION_CODE);
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    availableUpdate = update;
                    offerUpdateIfReady();
                });
            } catch (Exception failure) {
                Log.d(TAG, "Não foi possível consultar versões de teste.", failure);
            }
        });
    }

    @Override
    protected void onPause() {
        foreground = false;
        super.onPause();
    }

    private void offerUpdateIfReady() {
        TestAppUpdates.Update update = availableUpdate;
        if (!foreground || isFinishing() || isDestroyed() || update == null
                || update.code() <= promptedUpdateCode) return;
        promptedUpdateCode = update.code();
        new AlertDialog.Builder(this)
                .setTitle("Atualização disponível")
                .setMessage("A versão " + update.version()
                        + " está pronta. Baixe e confirme Atualizar no Android. Não desinstale o app.")
                .setNegativeButton("Agora não", null)
                .setPositiveButton("Atualizar", (dialog, which) -> {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(update.downloadUrl())));
                    } catch (ActivityNotFoundException failure) {
                        Toast.makeText(this, "Não encontrei um navegador para baixar a atualização.", Toast.LENGTH_LONG).show();
                        promptedUpdateCode = 0;
                    }
                })
                .show();
    }

    private void handleTvCertificateError(SslErrorHandler handler, SslError error) {
        String host = null;
        try {
            host = Uri.parse(error.getUrl()).getHost();
        } catch (Exception ignored) { }

        if (host == null || !host.equals(expectedTvIp) || !isPrivateIpv4(host)) {
            handler.cancel();
            return;
        }

        String fingerprint = certificateFingerprint(error.getCertificate());
        if (fingerprint == null) {
            handler.cancel();
            showCertificateMessage("Não foi possível identificar o certificado apresentado pela televisão. A conexão foi bloqueada.");
            return;
        }

        String savedFingerprint = preferences.getString(PREF_CERT_PREFIX + host, null);
        if (fingerprint.equals(savedFingerprint)) {
            handler.proceed();
            return;
        }

        if (savedFingerprint != null) {
            handler.cancel();
            showCertificateMessage("O certificado desta TV mudou. Por segurança, a conexão foi bloqueada. Revise a confiança do dispositivo antes de continuar.");
            return;
        }

        final String tvHost = host;
        final String certFingerprint = fingerprint;
        runOnUiThread(() -> new AlertDialog.Builder(MainActivity.this)
                .setTitle("Confiar nesta televisão?")
                .setMessage("O certificado HTTPS da TV " + tvHost + " é autoassinado. Confirme que este é o IP da sua Samsung e confira a impressão digital SHA-256:\n\n" + certFingerprint + "\n\nA confiança ficará salva somente para este IP e certificado.")
                .setPositiveButton("Confiar nesta TV", (dialog, which) -> {
                    preferences.edit().putString(PREF_CERT_PREFIX + tvHost, certFingerprint).apply();
                    handler.proceed();
                })
                .setNegativeButton("Cancelar", (dialog, which) -> handler.cancel())
                .setOnCancelListener(dialog -> handler.cancel())
                .show());
    }

    private void showCertificateMessage(String message) {
        runOnUiThread(() -> new AlertDialog.Builder(MainActivity.this)
                .setTitle("Conexão segura bloqueada")
                .setMessage(message)
                .setPositiveButton("OK", null)
                .show());
    }

    private String certificateFingerprint(SslCertificate certificate) {
        if (certificate == null) return null;
        try {
            Bundle state = SslCertificate.saveState(certificate);
            if (state == null) return null;
            byte[] der = state.getByteArray("x509-certificate");
            if (der == null || der.length == 0) return null;
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(der);
            StringBuilder result = new StringBuilder();
            for (byte value : digest) result.append(String.format(Locale.US, "%02X", value & 0xFF));
            return result.toString();
        } catch (Exception error) {
            Log.w(TAG, "Falha ao calcular fingerprint do certificado da TV.", error);
            return null;
        }
    }

    private boolean isPrivateIpv4(String value) {
        if (value == null || !value.matches("^(?:[0-9]{1,3}\\.){3}[0-9]{1,3}$")) return false;
        try {
            String[] octets = value.split("\\.");
            int a = Integer.parseInt(octets[0]);
            int b = Integer.parseInt(octets[1]);
            int c = Integer.parseInt(octets[2]);
            int d = Integer.parseInt(octets[3]);
            if (a > 255 || b > 255 || c > 255 || d > 255) return false;
            return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168);
        } catch (Exception ignored) {
            return false;
        }
    }

    private void monitorTvWifiNetwork() {
        ConnectivityManager connectivity = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (connectivity == null) return;
        NetworkRequest request = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build();
        ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) { reportWifiNetworkChange(); }

            @Override
            public void onLost(Network network) { reportWifiNetworkChange(); }

            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties properties) {
                reportWifiNetworkChange();
            }
        };
        try {
            connectivity.registerNetworkCallback(request, callback);
            wifiCallback = callback;
        } catch (RuntimeException failure) {
            Log.d(TAG, "Não foi possível monitorar a rede Wi-Fi.", failure);
        }
    }

    private void reportWifiNetworkChange() {
        networkHandler.removeCallbacks(updateTvWifi);
        networkHandler.postDelayed(updateTvWifi, 250);
    }

    private Network getWifiNetwork() {
        ConnectivityManager connectivity = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (connectivity == null) return null;

        Network activeNetwork = connectivity.getActiveNetwork();
        if (activeNetwork != null) {
            NetworkCapabilities activeCapabilities = connectivity.getNetworkCapabilities(activeNetwork);
            if (activeCapabilities != null && activeCapabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                return activeNetwork;
            }
        }

        for (Network network : connectivity.getAllNetworks()) {
            NetworkCapabilities capabilities = connectivity.getNetworkCapabilities(network);
            if (capabilities != null && capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                return network;
            }
        }
        return null;
    }

    private InetAddress getDirectedBroadcastAddress(Network wifiNetwork) {
        try {
            ConnectivityManager connectivity = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivity == null || wifiNetwork == null) return null;
            LinkProperties properties = connectivity.getLinkProperties(wifiNetwork);
            if (properties == null) return null;

            for (LinkAddress linkAddress : properties.getLinkAddresses()) {
                InetAddress address = linkAddress.getAddress();
                if (!(address instanceof Inet4Address) || !isPrivateIpv4(address.getHostAddress())) continue;
                int prefix = linkAddress.getPrefixLength();
                if (prefix < 0 || prefix > 32) continue;
                int ip = ByteBuffer.wrap(address.getAddress()).getInt();
                int mask = prefix == 0 ? 0 : (int) (0xFFFFFFFFL << (32 - prefix));
                int broadcast = (ip & mask) | ~mask;
                return InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(broadcast).array());
            }
        } catch (Exception error) {
            Log.w(TAG, "Não foi possível calcular o broadcast da rede Wi-Fi.", error);
        }
        return null;
    }

    private JSONObject fetchTvDevice(String ip, int timeoutMs) throws Exception {
        if (!isPrivateIpv4(ip)) throw new IllegalArgumentException("O IP da TV precisa pertencer a uma rede privada.");
        HttpURLConnection connection = null;
        try {
            URL url = new URL("http://" + ip + ":8001/api/v2/");
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(timeoutMs);
            connection.setReadTimeout(timeoutMs);
            connection.setUseCaches(false);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept", "application/json");
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IllegalStateException("A TV não retornou os dados de rede (HTTP " + status + ").");
            }

            StringBuilder body = new StringBuilder();
            try (InputStream input = connection.getInputStream();
                 BufferedReader reader = new BufferedReader(new InputStreamReader(input, java.nio.charset.StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    if (body.length() + line.length() > 262144) throw new IllegalStateException("Resposta da TV muito grande.");
                    body.append(line);
                }
            }

            JSONObject root = new JSONObject(body.toString());
            JSONObject device = root.optJSONObject("device");
            if (device == null) throw new IllegalStateException("A resposta da TV não contém os dados do dispositivo.");
            return device;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void returnVoiceInput(int id, String phrase, boolean unavailable) {
        if (pendingVoiceRequest != id) return;
        pendingVoiceRequest = 0;
        WebView active = webView;
        if (active == null || isFinishing() || isDestroyed()) return;
        active.evaluateJavascript(
                "if (window.receiveTvVoiceInput) window.receiveTvVoiceInput(" + id + ","
                        + (phrase == null ? "null" : JSONObject.quote(phrase)) + "," + unavailable + ");", null);
    }

    private void openVoiceRecognizer(int id) {
        if (pendingVoiceRequest != id || isFinishing() || isDestroyed()) return;
        Intent speech = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        speech.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        speech.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR");
        speech.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        speech.putExtra(RecognizerIntent.EXTRA_PROMPT, "Diga um comando, como: abaixe o volume");
        try {
            startActivityForResult(speech, REQUEST_VOICE);
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            returnVoiceInput(id, null, true);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_VOICE || pendingVoiceRequest == 0) return;
        ArrayList<String> results = resultCode == RESULT_OK && data != null
                ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
        String phrase = results == null || results.isEmpty() ? null : results.get(0);
        if (phrase != null && phrase.length() > 160) phrase = null;
        returnVoiceInput(pendingVoiceRequest, phrase, false);
    }

    private final class RemoteBridge {
        @JavascriptInterface
        public void startVoiceInput(int id) {
            if (id <= 0) return;
            runOnUiThread(() -> {
                if (!foreground || pendingVoiceRequest != 0 || isFinishing() || isDestroyed()) return;
                pendingVoiceRequest = id;
                if (preferences.getBoolean(PREF_VOICE_DISCLOSURE, false)) {
                    openVoiceRecognizer(id);
                    return;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("Comando de voz")
                        .setMessage("O reconhecimento de voz do Android pode enviar o áudio ao seu provedor. O Samsung Remote não grava áudio e só recebe o texto do comando.")
                        .setNegativeButton("Cancelar", (dialog, which) -> returnVoiceInput(id, null, false))
                        .setPositiveButton("Continuar", (dialog, which) -> {
                            preferences.edit().putBoolean(PREF_VOICE_DISCLOSURE, true).apply();
                            openVoiceRecognizer(id);
                        })
                        .setOnCancelListener(dialog -> returnVoiceInput(id, null, false))
                        .show();
            });
        }
        @JavascriptInterface
        public String getTvWifiNetwork() {
            // This is a temporary Android network handle, not the name or MAC of the Wi-Fi.
            Network wifi = getWifiNetwork();
            return wifi == null ? "" : Long.toString(wifi.getNetworkHandle());
        }
        @JavascriptInterface
        public void requestTvPowerState(String ip, int request) {
            if (!isPrivateIpv4(ip) || !ip.equals(expectedTvIp) || request <= 0) return;
            ioExecutor.execute(() -> {
                String state = "unknown";
                try {
                    String value = fetchTvDevice(ip, 2200).optString("PowerState", "").trim().toLowerCase(Locale.US);
                    if ("on".equals(value)) state = "on";
                    if ("off".equals(value) || "standby".equals(value)) state = "standby";
                } catch (Exception ignored) { }
                final String result = state;
                runOnUiThread(() -> {
                    WebView active = webView;
                    if (active == null || !ip.equals(expectedTvIp)) return;
                    active.evaluateJavascript(
                            "typeof window.receiveTvPowerState === 'function' && window.receiveTvPowerState("
                                    + request + "," + JSONObject.quote(result) + ")", null);
                });
            });
        }

        @JavascriptInterface
        public void setTvIp(String ip) {
            if (!isPrivateIpv4(ip)) return;
            expectedTvIp = ip;
            preferences.edit().putString(PREF_TV_IP, ip).apply();
        }

        @JavascriptInterface
        public String getTvToken(String ip) {
            if (!isPrivateIpv4(ip)) return "";
            String token = preferences.getString(TvTokenStore.preferenceKey(ip), "");
            return TvTokenStore.isValid(token) ? token : "";
        }

        @JavascriptInterface
        public void saveTvToken(String ip, String token) {
            if (!isPrivateIpv4(ip)) return;
            String normalized = TvTokenStore.normalize(token);
            if (normalized == null) return;
            preferences.edit().putString(TvTokenStore.preferenceKey(ip), normalized).apply();
        }

        @JavascriptInterface
        public void clearTvToken(String ip) {
            if (!isPrivateIpv4(ip)) return;
            preferences.edit().remove(TvTokenStore.preferenceKey(ip)).apply();
        }

        @JavascriptInterface
        public boolean isTvCertificateTrusted(String ip) {
            if (!isPrivateIpv4(ip)) return false;
            String fingerprint = preferences.getString(PREF_CERT_PREFIX + ip, null);
            return fingerprint != null && !fingerprint.isEmpty();
        }

        @JavascriptInterface
        public void rememberTv(String ip, int capabilityId) {
            if (!isPrivateIpv4(ip)) return;
            ioExecutor.execute(() -> {
                boolean supportsVoice = false;
                try {
                    JSONObject device = fetchTvDevice(ip, 4000);
                    supportsVoice = device.optBoolean("VoiceSupport", false);
                    String mac = device.optString("wifiMac", "");
                    if (WakeOnLan.isValidMacAddress(mac)) {
                        preferences.edit()
                                .putString(PREF_TV_IP, ip)
                                .putString(PREF_TV_MAC_PREFIX + ip, mac.toUpperCase(Locale.US).replace('-', ':'))
                                .apply();
                        Log.i(TAG, "Endereço MAC Wi-Fi da TV salvo para uso no Wake-on-LAN.");
                    }
                } catch (Exception error) {
                    Log.w(TAG, "Não foi possível ler os dados da TV nesta conexão.", error);
                }
                final boolean available = supportsVoice;
                runOnUiThread(() -> {
                    WebView active = webView;
                    if (active == null || !ip.equals(expectedTvIp) || capabilityId <= 0) return;
                    active.evaluateJavascript(
                            "if (window.receiveTvVoiceSupport) window.receiveTvVoiceSupport("
                                    + capabilityId + "," + available + ");", null);
                });
            });
        }

        @JavascriptInterface
        public String wakeTv(String ip) {
            if (!isPrivateIpv4(ip)) return "invalid_ip";
            String savedIp = preferences.getString(PREF_TV_IP, null);
            if (savedIp != null && !savedIp.equals(ip)) return "ip_mismatch";

            String mac = preferences.getString(PREF_TV_MAC_PREFIX + ip, null);
            if (!WakeOnLan.isValidMacAddress(mac)) return "missing_mac";

            try {
                Network wifiNetwork = getWifiNetwork();
                if (wifiNetwork == null) return "wifi_unavailable";
                int sent = WakeOnLan.send(mac, ip, getDirectedBroadcastAddress(wifiNetwork), wifiNetwork);
                if (sent == (WakeOnLan.STANDARD_SENT | WakeOnLan.SAMSUNG_SENT)) return "sent_both";
                return (sent & WakeOnLan.SAMSUNG_SENT) != 0 ? "sent_samsung" : "sent_standard";
            } catch (Exception error) {
                Log.e(TAG, "Falha ao enviar pacote Wake-on-LAN.", error);
                return "error";
            }
        }
    }

    @Override
    public void onBackPressed() {
        WebView active = webView;
        if (active == null) {
            super.onBackPressed();
            return;
        }
        active.evaluateJavascript(
                "typeof window.dismissConnectionUi === 'function' && window.dismissConnectionUi()",
                handled -> {
                    if (webView != active || isFinishing() || isDestroyed() || "true".equals(handled)) return;
                    if (active.canGoBack()) active.goBack();
                    else super.onBackPressed();
                });
    }

    @Override
    protected void onDestroy() {
        networkHandler.removeCallbacks(updateTvWifi);
        if (wifiCallback != null) {
            ConnectivityManager connectivity = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivity != null) connectivity.unregisterNetworkCallback(wifiCallback);
            wifiCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("SamsungRemoteNative");
            webView.destroy();
            webView = null;
        }
        ioExecutor.shutdownNow();
        updateExecutor.shutdownNow();
        super.onDestroy();
    }
}
