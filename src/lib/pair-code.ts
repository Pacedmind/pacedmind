/**
 * One code that pairs another computer with Execute here: where to reach this computer (a private IPv4 address and
 * the port it shares Execute on) and T3's one-time pairing code, in T3's own alphabet, so the other computer needs
 * nothing else. The address part comes first, then T3's twelve characters.
 */

/** T3's PAIRING_CODE_ALPHABET: no 0, 1, I or O. */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const SECRET = 12;

/** The private ranges an address can be in, by the two bits that name it: a tailnet (Tailscale's), then the LANs'. */
const RANGES = [
  { net: [100, 64, 0, 0], bits: 22 },
  { net: [192, 168, 0, 0], bits: 16 },
  { net: [10, 0, 0, 0], bits: 24 },
  { net: [172, 16, 0, 0], bits: 20 },
].map((r) => ({ net: toNumber(r.net), bits: r.bits }));

function toNumber(parts: number[]): number {
  return parts.reduce((n, p) => n * 256 + p, 0);
}

/** How many characters an address in a range takes: its host bits, the port's 16 and the range's 2. */
const width = (bits: number) => Math.ceil((bits + 18) / 5);

/** The code for an address and port here and T3's code; null when the address isn't in a private range. */
export function pairCode(address: string, port: number, secret: string): string | null {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !new RegExp(`^[${ALPHABET}]{${SECRET}}$`).test(secret)) return null;
  const ip = toNumber(parts);
  const kind = RANGES.findIndex((r) => Math.floor(ip / 2 ** r.bits) === Math.floor(r.net / 2 ** r.bits));
  if (kind < 0) return null;
  let value = ((ip % 2 ** RANGES[kind].bits) * 65536 + port) * 4 + kind;
  let out = "";
  for (let i = 0; i < width(RANGES[kind].bits); i++) {
    out = ALPHABET[value % 32] + out;
    value = Math.floor(value / 32);
  }
  return out + secret;
}

/** What a code says (spaces, dashes and case don't matter); null when it isn't one. */
export function readPairCode(text: string): { address: string; port: number; secret: string } | null {
  const code = text.toUpperCase().replace(/[\s-]/g, "");
  if (!new RegExp(`^[${ALPHABET}]+$`).test(code) || code.length <= SECRET) return null;
  const head = code.slice(0, -SECRET);
  let value = 0;
  for (const c of head) value = value * 32 + ALPHABET.indexOf(c);
  const kind = value % 4;
  const range = RANGES[kind];
  if (head.length !== width(range.bits)) return null;
  const rest = Math.floor(value / 4);
  const port = rest % 65536;
  const host = Math.floor(rest / 65536);
  if (port < 1 || host >= 2 ** range.bits) return null;
  let ip = range.net + host;
  const parts: number[] = [];
  for (let i = 0; i < 4; i++) {
    parts.unshift(ip % 256);
    ip = Math.floor(ip / 256);
  }
  return { address: parts.join("."), port, secret: code.slice(-SECRET) };
}

/** A code in groups of four, easier to read out and type. */
export const showPairCode = (code: string) => code.match(/.{1,4}/g)?.join(" ") ?? code;
