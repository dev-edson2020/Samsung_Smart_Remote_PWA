package com.edson.samsungremote;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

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
        assertTrue(WakeOnLan.isValidMacAddress("00-11-22-33-44-55"));
        assertFalse(WakeOnLan.isValidMacAddress("00:11:22:33:44"));
        assertFalse(WakeOnLan.isValidMacAddress("not-a-mac"));
    }

    @Test
    public void samsungWifiWakePacketPreservesMagicHeaderAndIncludesSamsungMarker() {
        String mac = "00:11:22:33:44:55";
        byte[] packet = WakeOnLan.buildSamsungWowPacket(mac);
        assertEquals(120, packet.length);
        assertArrayEquals(WakeOnLan.buildMagicPacket(mac), Arrays.copyOfRange(packet, 0, 102));
        assertArrayEquals(new byte[6], Arrays.copyOfRange(packet, 102, 108));
        assertEquals("SECWOW", new String(packet, 108, 6, StandardCharsets.US_ASCII));
        assertArrayEquals(new byte[6], Arrays.copyOfRange(packet, 114, 120));
    }
}
