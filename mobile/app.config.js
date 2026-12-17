/* eslint-disable @typescript-eslint/no-require-imports */
const { version } = require("./package.json");
const { validateOrigin } = require("./navigation.cjs");

const origin = validateOrigin(process.env.PACEDMIND_MOBILE_ORIGIN || "https://app.pacedmind.com");
module.exports = {
  expo: {
    name: "PacedMind",
    slug: "pacedmind",
    scheme: "pacedmind",
    platforms: ["ios", "android"],
    version,
    ...(process.env.EXPO_OWNER ? { owner: process.env.EXPO_OWNER } : {}),
    orientation: "default",
    userInterfaceStyle: "dark",
    icon: "./assets/icon.png",
    ios: {
      bundleIdentifier: process.env.PACEDMIND_IOS_BUNDLE_ID || "com.pacedmind.mobile",
      buildNumber: "1",
      supportsTablet: true,
      infoPlist: {
        // HTTPS only, except your own computers' Execute on your local network (plain HTTP to a private address, which
        // the Execute view's navigation policy limits to the one paired computer). No arbitrary loads, no camera or location.
        // The microphone is for voice notes only (voice.jsx), while the app is in front.
        NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true },
        NSLocalNetworkUsageDescription: "PacedMind connects to Execute on your own computers over your Wi-Fi or Tailscale.",
      },
    },
    android: {
      package: process.env.PACEDMIND_ANDROID_PACKAGE || "com.pacedmind.mobile",
      versionCode: 1,
      // Haptic feedback under the finger (theme.jsx), the fingerprint (or the phone's PIN) for the app lock (lock.jsx),
      // and the microphone for voice notes (voice.jsx), which the phone asks you for at the first one; nothing else.
      permissions: ["android.permission.VIBRATE", "android.permission.USE_BIOMETRIC", "android.permission.RECORD_AUDIO"],
      blockedPermissions: [
        "android.permission.CAMERA", "android.permission.POST_NOTIFICATIONS",
        "android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK", "android.permission.FOREGROUND_SERVICE_MICROPHONE",
        // What expo-audio's player would bring (media3); the app only records.
        "android.permission.WAKE_LOCK", "android.permission.ACCESS_NETWORK_STATE",
        "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.SYSTEM_ALERT_WINDOW",
      ],
      allowBackup: false,
      adaptiveIcon: { foregroundImage: "./assets/adaptive-icon.png", backgroundColor: "#000000" },
    },
    plugins: ["./plugins/dark-launch", ["expo-build-properties", {
      // Cleartext for Execute on your own computers only: T3's server there speaks plain HTTP on a private address.
      // Every view's navigation policy (navigation.cjs) still blocks plain HTTP anywhere else.
      android: { compileSdkVersion: 36, targetSdkVersion: 36, usesCleartextTraffic: true },
    }], ["expo-local-authentication", { faceIDPermission: "PacedMind uses Face ID to unlock the app." }],
    // Recording only, and only in front: no background recording, no playback service, no notification.
    ["expo-audio", {
      microphonePermission: "PacedMind records your voice notes with the microphone.",
      enableBackgroundRecording: false, enableBackgroundPlayback: false,
    }]],
    updates: { enabled: false },
    extra: {
      origin,
      ...(process.env.EXPO_PROJECT_ID ? { eas: { projectId: process.env.EXPO_PROJECT_ID } } : {}),
    },
  },
};
