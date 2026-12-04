package com.edson.samsungremote;

import android.net.Network;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.LinkedHashMap;
import java.util.Map;

final class WakeOnLan {
    private static final int PORT = 9;
    private static final int SEND_ROUNDS = 5;
    private static final long SEND_INTERVAL_MS = 250L;

    private WakeOnLan() { }

    static boolean isValidMacAddress(String macAddress) {
        return macAddress != null
                && macAddress.trim().matches("(?i)^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$");
    }

    static byte[] buildMagicPacket(String macAddress) {
        if (!isValidMacAddress(macAddress)) {
            throw new IllegalArgumentException("Endereço MAC inválido.");
        }

        String[] parts = macAddress.replace('-', ':').split(":");
        byte[] mac = new byte[6];
        for (int i = 0; i < 6; i++) {
            mac[i] = (byte) Integer.parseInt(parts[i], 16);
        }

        byte[] packet = new byte[102];
        for (int i = 0; i < 6; i++) packet[i] = (byte) 0xFF;
        for (int repeat = 0; repeat < 16; repeat++) {
            System.arraycopy(mac, 0, packet, 6 + (repeat * 6), 6);
        }
        return packet;
    }

    static void send(String macAddress, String tvIp, InetAddress directedBroadcast, Network wifiNetwork) throws IOException {
        byte[] payload = buildMagicPacket(macAddress);
        Map<String, InetAddress> destinations = new LinkedHashMap<>();
        destinations.put("255.255.255.255", InetAddress.getByName("255.255.255.255"));
        if (directedBroadcast != null) {
            destinations.put(directedBroadcast.getHostAddress(), directedBroadcast);
        }
        if (tvIp != null && !tvIp.isEmpty()) {
            InetAddress unicast = InetAddress.getByName(tvIp);
            destinations.put(unicast.getHostAddress(), unicast);
        }

        try (DatagramSocket socket = new DatagramSocket()) {
            if (wifiNetwork != null) wifiNetwork.bindSocket(socket);
            socket.setBroadcast(true);
            int sent = 0;
            IOException firstFailure = null;
            for (int round = 0; round < SEND_ROUNDS; round++) {
                for (InetAddress destination : destinations.values()) {
                    try {
                        socket.send(new DatagramPacket(payload, payload.length, destination, PORT));
                        sent++;
                    } catch (IOException failure) {
                        // One unavailable destination doesn't invalidate other routes to the paired TV.
                        if (firstFailure == null) firstFailure = failure;
                    }
                }
                if (round + 1 < SEND_ROUNDS) {
                    try {
                        Thread.sleep(SEND_INTERVAL_MS);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new IOException("Envio do sinal Wake-on-LAN interrompido.", interrupted);
                    }
                }
            }
            if (sent == 0) throw new IOException("Não foi possível enviar o sinal por nenhuma rota.", firstFailure);
        }
    }
}
