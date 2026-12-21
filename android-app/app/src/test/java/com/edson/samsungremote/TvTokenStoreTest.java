package com.edson.samsungremote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class TvTokenStoreTest {
    @Test
    public void normalizesAndAcceptsReusableTokens() {
        assertEquals("token-123", TvTokenStore.normalize("  token-123  "));
        assertTrue(TvTokenStore.isValid("token-123"));
    }

    @Test
    public void rejectsMissingOrOversizedTokens() {
        assertNull(TvTokenStore.normalize(null));
        assertNull(TvTokenStore.normalize("   "));
        assertFalse(TvTokenStore.isValid(new String(new char[2049]).replace('\0', 'x')));
    }

    @Test
    public void storesTokensUnderTheTvIp() {
        assertEquals("tv_token:192.168.1.4", TvTokenStore.preferenceKey("192.168.1.4"));
        assertFalse(TvTokenStore.preferenceKey("192.168.1.4").equals(TvTokenStore.preferenceKey("192.168.1.5")));
    }
}
