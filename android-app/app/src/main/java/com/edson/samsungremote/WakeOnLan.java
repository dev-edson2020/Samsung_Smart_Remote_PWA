package com.edson.samsungremote;

import android.net.Network;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;

final class WakeOnLan {
    private static final int STANDARD_PORT = 9;
    private static final int SAMSUNG_WOW_PORT = 2014;
    static final int STANDARD_SENT = 1;
    static final int SAMSUNG_SENT = 2;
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

        String[] parts = macAddress.trim().replace('-', ':').split(":");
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

    // Wire format compatible with the Samsung Smart View Wi-Fi wake path; legacy WOL stays separate.
    static byte[] buildSamsungWowPacket(String macAddress) {
        byte[] payload = Arrays.copyOf(buildMagicPacket(macAddress), 120);
        byte[] marker = "SECWOW".getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(marker, 0, payload, 108, marker.length);
        return payload;
    }

    private static DatagramSocket openSocket(Network wifiNetwork, int sourcePort) throws IOException {
        DatagramSocket socket = new DatagramSocket(null);
        try {
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(sourcePort));
            if (wifiNetwork != null) wifiNetwork.bindSocket(socket);
            socket.setBroadcast(true);
            return socket;
        } catch (IOException | RuntimeException failure) {
            socket.close();
            throw failure;
        }
    }

    static int send(String macAddress, String tvIp, InetAddress directedBroadcast, Network wifiNetwork) throws IOException {
        byte[] standard = buildMagicPacket(macAddress);
        byte[] samsung = buildSamsungWowPacket(macAddress);
        Map<String, InetAddress> destinations = new LinkedHashMap<>();
        destinations.put("255.255.255.255", InetAddress.getByName("255.255.255.255"));
        if (directedBroadcast != null) {
            destinations.put(directedBroadcast.getHostAddress(), directedBroadcast);
        }
        if (tvIp != null && !tvIp.isEmpty()) {
            InetAddress unicast = InetAddress.getByName(tvIp);
            destinations.put(unicast.getHostAddress(), unicast);
        }

        DatagramSocket standardSocket = null;
        DatagramSocket samsungSocket = null;
        try {
            IOException firstFailure = null;
            try {
                samsungSocket = openSocket(wifiNetwork, SAMSUNG_WOW_PORT);
            } catch (IOException failure) { firstFailure = failure; }
            try {
                standardSocket = openSocket(wifiNetwork, 0);
            } catch (IOException failure) { if (firstFailure == null) firstFailure = failure; }
            if (samsungSocket == null && standardSocket == null) {
                throw new IOException("Não foi possível abrir a rede para ligar a TV.", firstFailure);
            }

            int sent = 0;
            for (int round = 0; round < SEND_ROUNDS; round++) {
                for (InetAddress destination : destinations.values()) {
                    if (samsungSocket != null) {
                        try {
                            samsungSocket.send(new DatagramPacket(samsung, samsung.length, destination, SAMSUNG_WOW_PORT));
                            sent |= SAMSUNG_SENT;
                        } catch (IOException failure) { if (firstFailure == null) firstFailure = failure; }
                    }
                    if (standardSocket != null) {
                        try {
                            standardSocket.send(new DatagramPacket(standard, standard.length, destination, STANDARD_PORT));
                            sent |= STANDARD_SENT;
                        } catch (IOException failure) { if (firstFailure == null) firstFailure = failure; }
                    }
                }
                if (round + 1 < SEND_ROUNDS) {
                    try {
                        Thread.sleep(SEND_INTERVAL_MS);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        if (sent != 0) return sent;
                        throw new IOException("Envio do sinal de rede interrompido.", interrupted);
                    }
                }
            }
            if (sent == 0) throw new IOException("Não foi possível enviar o sinal por nenhuma rota.", firstFailure);
            return sent;
        } finally {
            if (samsungSocket != null) samsungSocket.close();
            if (standardSocket != null) standardSocket.close();
        }
    }
}
