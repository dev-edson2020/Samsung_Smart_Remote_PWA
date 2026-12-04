package com.edson.samsungremote;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class TestAppUpdatesTest {
    private static JSONObject release(int code, String version) throws Exception {
        String tag = "android-teste-" + code + "-v" + version;
        String name = "Samsung-Remote-Teste.apk";
        return new JSONObject()
                .put("draft", false).put("prerelease", true).put("tag_name", tag)
                .put("assets", new JSONArray().put(new JSONObject().put("name", name).put("state", "uploaded")
                        .put("browser_download_url", "https://github.com/dev-edson2020/Samsung_Smart_Remote_PWA/releases/download/"
                                + tag + "/" + name)));
    }

    @Test public void onlyNewerBetaVersionsAppear() throws Exception {
        assertNull(TestAppUpdates.newest(new JSONArray().put(release(8, "1.0.7")).put(release(7, "1.0.6")), 8));
        var update = TestAppUpdates.newest(new JSONArray().put(release(9, "1.0.8")).put(release(12, "1.1.1"))
                .put(release(10, "1.0.9")), 8);
        assertEquals(12, update.code());
        assertEquals("1.1.1", update.version());
        assertTrue(update.downloadUrl().endsWith("/android-teste-12-v1.1.1/Samsung-Remote-Teste.apk"));
    }

    @Test public void rejectsDraftsNonBetaAndWrongFiles() throws Exception {
        var list = new JSONArray().put(release(9, "1.0.8").put("draft", true))
                .put(release(10, "1.0.9").put("prerelease", false))
                .put(release(11, "1.1.0").put("assets", new JSONArray()))
                .put(release(13, "1.1.2").put("tag_name", "android-teste-2147483648-v1.1.2"));
        assertNull(TestAppUpdates.newest(list, 8));
    }

    @Test public void rejectsUntrustedAssetUrl() throws Exception {
        var bad = release(9, "1.0.8");
        bad.getJSONArray("assets").getJSONObject(0).put("browser_download_url", "https://example.org/fake.apk");
        assertNull(TestAppUpdates.newest(new JSONArray().put(bad), 8));
    }
}
