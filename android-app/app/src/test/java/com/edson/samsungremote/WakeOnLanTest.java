package com.edson.samsungremote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class WakeOnLanTest {
    @Test
    public void buildsStandardMagicPacketWithCorrectLengthAndHeader() {
        byte[] packet = WakeOnLan.buildMagicPacket("AA:BB:CC:DD:EE:FF");
        assertEquals(102, packet.length);
        for (int i = 0; i < 6; i++) assertEquals((byte) 0xFF, packet[i]);
    }

    @Test
    public void repeatsMacSixteenTimes() {
        byte[] packet = WakeOnLan.buildMagicPacket("AA-BB-CC-DD-EE-FF");
        byte[] mac = new byte[] {(byte) 0xAA, (byte) 0xBB, (byte) 0xCC, (byte) 0xDD, (byte) 0xEE, (byte) 0xFF};
        for (int repeat = 0; repeat < 16; repeat++) {
            for (int octet = 0; octet < 6; octet++) {
                assertEquals(mac[octet], packet[6 + repeat * 6 + octet]);
            }
        }
    }

    @Test
    public void validatesMacAddress() {
        assertTrue(WakeOnLan.isValidMacAddress("AA:BB:CC:DD:EE:FF"));
        assertTrue(WakeOnLan.isValidMacAddress("44-5C-E9-6B-E5-49"));
        assertFalse(WakeOnLan.isValidMacAddress("44:5C:E9:6B:E5"));
        assertFalse(WakeOnLan.isValidMacAddress("not-a-mac"));
    }
}
