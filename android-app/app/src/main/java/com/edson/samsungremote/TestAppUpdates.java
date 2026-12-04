package com.edson.samsungremote;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class TestAppUpdates {
    private static final String REPO = "dev-edson2020/Samsung_Smart_Remote_PWA";
    private static final String ASSET = "Samsung-Remote-Teste.apk";
    private static final Pattern TAG = Pattern.compile("android-teste-([1-9][0-9]{0,8})-v([0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4})");

    record Update(int code, String version, String downloadUrl) {}

    static Update check(int installedCode) throws IOException, JSONException {
        HttpURLConnection connection = (HttpURLConnection) URI.create("https://api.github.com/repos/"
                + REPO + "/releases?per_page=30").toURL().openConnection();
        try {
            connection.setConnectTimeout(4500);
            connection.setReadTimeout(4500);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept", "application/vnd.github+json");
            connection.setRequestProperty("User-Agent", "Samsung-Remote-Teste-Android");
            if (connection.getResponseCode() != 200) return null;
            try (InputStream in = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    if (bytes.size() + n > 512 * 1024) throw new IOException("Resposta de versões muito grande");
                    bytes.write(buffer, 0, n);
                }
                return newest(new JSONArray(new String(bytes.toByteArray(), StandardCharsets.UTF_8)), installedCode);
            }
        } finally {
            connection.disconnect();
        }
    }

    static Update newest(JSONArray releases, int installedCode) {
        Update newest = null;
        for (int i = 0; i < releases.length(); i++) {
            JSONObject release = releases.optJSONObject(i);
            if (release == null || release.optBoolean("draft", true) || !release.optBoolean("prerelease")) continue;
            String tag = release.optString("tag_name");
            Matcher match = TAG.matcher(tag);
            if (!match.matches()) continue;
            int code = Integer.parseInt(match.group(1));
            if (code <= installedCode || (newest != null && code <= newest.code())) continue;
            JSONArray assets = release.optJSONArray("assets");
            if (assets == null) continue;
            String url = "https://github.com/" + REPO + "/releases/download/" + tag + "/" + ASSET;
            for (int j = 0; j < assets.length(); j++) {
                JSONObject asset = assets.optJSONObject(j);
                if (asset != null && ASSET.equals(asset.optString("name"))
                        && "uploaded".equals(asset.optString("state"))
                        && url.equals(asset.optString("browser_download_url"))) {
                    newest = new Update(code, match.group(2), url);
                    break;
                }
            }
        }
        return newest;
    }

    private TestAppUpdates() {}
}
