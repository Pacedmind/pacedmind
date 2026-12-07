/**
 * Tailscale on this computer, as the header's Tailscale panel and Settings → Computers show it (src/server/tailscale.ts):
 * whether it's there and connected, this computer on the tailnet, and the tailnet's other devices.
 */
export type TailscaleState =
  /** Not installed here. */
  | "missing"
  /** Installed, but its service isn't running. */
  | "off"
  /** Disconnected (Disconnect, or `tailscale down`). */
  | "stopped"
  /** Not signed in, or this device waits for the tailnet's admin. */
  | "needs-login"
  | "starting"
  | "running";

export interface TailscaleDevice {
  /** Its host name on the tailnet. */
  name: string;
  /** Its MagicDNS name (name.tailnet.ts.net), without the trailing dot. */
  dnsName: string | null;
  os: string;
  online: boolean;
  /** Its tailnet IPv4 address. */
  address: string | null;
  /** When the tailnet last saw it, while it's offline; null when online or never. */
  lastSeen: string | null;
}

export interface TailscaleView {
  state: TailscaleState;
  /** The tailnet's name, while signed in. */
  tailnet: string | null;
  /** This computer on the tailnet, while signed in. */
  self: TailscaleDevice | null;
  /** The tailnet's other devices: online first, then by name. */
  peers: TailscaleDevice[];
  /** What went wrong asking it, when something did. */
  problem: string | null;
}

/** Whether a tailnet device is one of the account's PacedMind computers: by its host name, which is their default name. */
export function sameComputer(device: TailscaleDevice, computerName: string): boolean {
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return !!computerName && key(device.name) === key(computerName);
}
