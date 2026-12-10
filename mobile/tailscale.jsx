import { Linking, Platform } from "react-native";
import { startActivityAsync } from "expo-intent-launcher";
import { useSheet } from "./sheet";
import { Button } from "./ui";

const ANDROID_PACKAGE = "com.tailscale.ipn";
const SHORTCUT = "shortcuts://run-shortcut?name=Connect%20Tailscale";
const APP_STORE = "https://apps.apple.com/app/tailscale/id1470499037";
const PLAY_STORE = "https://play.google.com/store/apps/details?id=com.tailscale.ipn";

/** Start the Android client's Connect action, or invoke the iPhone's user-created Connect shortcut. */
export function ConnectTailscale({ onConnecting }) {
  const { ask, note } = useSheet();
  const open = (url) => Linking.openURL(url).catch(() => note("Couldn't open that link."));

  async function connect() {
    if (Platform.OS === "android") {
      try {
        await startActivityAsync("com.tailscale.ipn.CONNECT_VPN", {
          packageName: ANDROID_PACKAGE,
          className: ANDROID_PACKAGE + ".AutomationActivity",
        });
        onConnecting?.();
      } catch {
        try {
          await Linking.openURL("tailscale://navigate");
        } catch {
          ask({
            title: "Open Tailscale",
            message: "Open Tailscale on your phone and tap Connect, then return to PacedMind.",
            actions: [{ text: "Google Play", onPress: () => open(PLAY_STORE) }],
          });
        }
      }
      return;
    }
    ask({
      title: "Connect Tailscale",
      message: "On iPhone, create a shortcut named ?Connect Tailscale? with the Tailscale Connect action. You can also connect directly in the Tailscale app.",
      actions: [
        { text: "Run shortcut", primary: true, onPress: () => open(SHORTCUT) },
        { text: "Open Shortcuts", onPress: () => open("shortcuts://") },
        { text: "Open Tailscale in App Store", onPress: () => open(APP_STORE) },
      ],
    });
  }

  return <Button small label="Connect Tailscale" onPress={connect} />;
}
