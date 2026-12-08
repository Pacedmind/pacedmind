/** The web page has no native message bridge. A redirect cannot grant native capabilities. */
function validateOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("PACEDMIND_MOBILE_ORIGIN must be an HTTPS origin without a path, credentials or query.");
  }
  return url.origin;
}

/**
 * Development builds only (App.jsx checks __DEV__): the hosted app running on the developer's computer, reached over
 * USB (adb reverse), so plain HTTP to this exact origin and nothing else. Null for anything else.
 */
function devOrigin(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname) || !url.port
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function navigationDecision(value, origin) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return "block";
    // Plain HTTP only to the origin itself, which validateOrigin keeps HTTPS outside development (devOrigin).
    if (url.protocol !== "https:" && url.origin !== origin) return "block";
    return url.origin === origin ? "internal" : "external";
  } catch {
    return "block";
  }
}

/** Share only planner paths; never auth callbacks, query strings, tokens or account settings. */
function shareableUrl(value, origin) {
  if (navigationDecision(value, origin) !== "internal") return null;
  const url = new URL(value);
  if (!/^\/(today|inbox|upcoming|calendar|timeline|projects|roadmap|sessions|project|area)(\/|$)/.test(url.pathname)) return null;
  return `${origin}${url.pathname}`;
}

/** A PKCE authorization code only: the verifier and session cookies stay in this app's WebView. */
function nativeCallbackUrl(value, origin) {
  try {
    const url = new URL(value);
    if (url.protocol !== "pacedmind:" || url.hostname !== "auth" || url.pathname !== "/callback" || url.port || url.username || url.password || url.hash) return null;
    const allowed = new Set(["code", "next", "via", "error"]);
    if ([...url.searchParams.keys()].some((key) => !allowed.has(key) || url.searchParams.getAll(key).length !== 1)) return null;
    const errors = { cancelled: "Signing in was cancelled. Try again.", expired: "That sign-in link has expired. Start again from PacedMind.", invalid: "That sign-in link is incomplete. Try again." };
    const error = url.searchParams.get("error");
    if (error) return errors[error] && !url.searchParams.has("code") ? `${origin}/login?error=${encodeURIComponent(errors[error])}` : null;
    const code = url.searchParams.get("code");
    if (!code || !/^[A-Za-z0-9_-]{1,2048}$/.test(code)) return null;
    const target = new URL("/auth/callback", origin);
    target.searchParams.set("code", code);
    const next = url.searchParams.get("next");
    // The hosted callback checks its full destination allowlist again.
    if (next && (["/today", "/settings/account", "/settings/security", "/login/new-password"].includes(next)
      || /^\/oauth\/consent\?authorization_id=[A-Za-z0-9_-]{1,200}$/.test(next))) target.searchParams.set("next", next);
    if (url.searchParams.get("via") === "google") target.searchParams.set("via", "google");
    return target.href;
  } catch {
    return null;
  }
}

/*
 * Execute on your computer: its agent threads, from T3's server on a computer of yours, which PacedMind there shares
 * only on private addresses (Settings → General → Execute → Other computers: a LAN's, or a tailnet's such as
 * Tailscale's 100.64.0.0/10). That's plain HTTP inside your own network, so the Execute view allows exactly the one
 * paired address and nothing else over cleartext.
 */

/** A private IPv4 address as the computer's share port accepts it: RFC 1918, or a tailnet's (CGNAT). Never loopback or link-local. */
function isPrivateIPv4(host) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  const [a, b, c, d] = host.split(".").map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** The origin of a computer's Execute (http://192.168.1.5:3999), or null for anything else. */
function executeOrigin(value) {
  try {
    const url = new URL(String(value).trim());
    if (url.protocol !== "http:" || url.username || url.password || !url.port || !isPrivateIPv4(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/*
 * The pairing code a computer shows (Devices → Show pairing code, or Settings → General → Execute → Pair a computer):
 * its private address and Execute's port, then T3's one-time code, as src/lib/pair-code.ts writes it. Kept in step
 * with that file: the same alphabet, ranges and widths.
 */
const PAIR_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const PAIR_SECRET = 12;
const PAIR_RANGES = [
  { net: [100, 64, 0, 0], bits: 22 },
  { net: [192, 168, 0, 0], bits: 16 },
  { net: [10, 0, 0, 0], bits: 24 },
  { net: [172, 16, 0, 0], bits: 20 },
].map((r) => ({ net: r.net.reduce((n, p) => n * 256 + p, 0), bits: r.bits }));

/** What a pairing code says (spaces, dashes and case don't matter): address, port and T3's code; null otherwise. */
function readPairCode(text) {
  const code = String(text).toUpperCase().replace(/[\s-]/g, "");
  if (!new RegExp(`^[${PAIR_ALPHABET}]+$`).test(code) || code.length <= PAIR_SECRET) return null;
  const head = code.slice(0, -PAIR_SECRET);
  let value = 0;
  for (const c of head) value = value * 32 + PAIR_ALPHABET.indexOf(c);
  const range = PAIR_RANGES[value % 4];
  if (head.length !== Math.ceil((range.bits + 18) / 5)) return null;
  const rest = Math.floor(value / 4);
  const port = rest % 65536;
  const host = Math.floor(rest / 65536);
  if (port < 1 || host >= 2 ** range.bits) return null;
  let ip = range.net + host;
  const parts = [];
  for (let i = 0; i < 4; i++) {
    parts.unshift(ip % 256);
    ip = Math.floor(ip / 256);
  }
  return { address: parts.join("."), port, secret: code.slice(-PAIR_SECRET) };
}

/**
 * What pairs this phone with a computer's Execute: the code that computer shows, or its older pairing link
 * (http://192.168.1.5:3999/pair#token=CODE). Gives its Execute origin and the page that pairs this phone with it once
 * (T3 trades the one-time code for a session cookie in the Execute view). Null for anything else, so what's pasted
 * can't send the view anywhere but a computer's pairing page.
 */
function executePairing(value) {
  const code = readPairCode(value);
  if (code) {
    const origin = executeOrigin(`http://${code.address}:${code.port}`);
    return origin ? { origin, url: `${origin}/pair#token=${encodeURIComponent(code.secret)}` } : null;
  }
  try {
    const url = new URL(String(value).trim());
    const origin = executeOrigin(url.href);
    if (!origin || url.pathname !== "/pair" || url.search) return null;
    const params = new URLSearchParams(url.hash.slice(1));
    const token = params.get("token");
    if ([...params.keys()].length !== 1 || !token || !/^[A-Za-z0-9-]{6,64}$/.test(token)) return null;
    return { origin, url: `${origin}/pair#token=${encodeURIComponent(token)}` };
  } catch {
    return null;
  }
}

/** Where the Execute view may go: its paired computer stays in it; HTTPS elsewhere asks first; anything else is blocked. */
function executeNavigation(value, paired) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return "block";
    if (url.origin === paired && url.protocol === "http:") return "internal";
    // T3's UI loads nothing from elsewhere; about:blank is the WebView's own empty page.
    if (url.href === "about:blank") return "internal";
    return url.protocol === "https:" ? "external" : "block";
  } catch {
    return "block";
  }
}

/**
 * The pairing a computer sealed for this phone through the account ({ code, port, addresses }, opened by
 * pairing-crypto.cjs): T3's one-time code and the computer's Execute origins, its tailnet's first (they stay the same
 * when the phone changes networks). Null for anything else.
 */
function sealedPairing(payload) {
  if (!payload || typeof payload !== "object") return null;
  const { code, port, addresses } = payload;
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{6,128}$/.test(code)) return null;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !Array.isArray(addresses)) return null;
  const origins = [...new Set(addresses.slice(0, 8).map((a) => executeOrigin(`http://${a}:${port}`)).filter(Boolean))];
  if (!origins.length) return null;
  const tailnet = (o) => new URL(o).hostname.startsWith("100.");
  return { code, origins: [...origins.filter(tailnet), ...origins.filter((o) => !tailnet(o))] };
}

/** The page of a computer's Execute that trades T3's one-time code for the view's session. */
const pairUrl = (origin, code) => `${origin}/pair#token=${encodeURIComponent(code)}`;

module.exports = {
  validateOrigin, devOrigin, navigationDecision, shareableUrl, nativeCallbackUrl, isPrivateIPv4, executeOrigin, readPairCode, executePairing,
  executeNavigation, sealedPairing, pairUrl,
};
