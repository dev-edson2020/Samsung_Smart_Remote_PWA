package com.edson.samsungremote;

final class TvTokenStore {
    private static final int MAX_TOKEN_LENGTH = 2048;

    private TvTokenStore() { }

    static String preferenceKey(String ip) {
        return "tv_token:" + ip;
    }

    static String normalize(String token) {
        if (token == null) return null;
        String normalized = token.trim();
        if (normalized.isEmpty() || normalized.length() > MAX_TOKEN_LENGTH) return null;
        return normalized;
    }

    static boolean isValid(String token) {
        return normalize(token) != null;
    }
}
