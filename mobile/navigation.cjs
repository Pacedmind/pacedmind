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

/**
 * The pairing link a computer shows (http://192.168.1.5:3999/pair#token=CODE): its Execute origin and the page that
 * pairs this phone with it once (T3 trades the one-time code for a session cookie in the Execute view). Null for
 * anything else, so a pasted link can't send the view anywhere but a computer's pairing page.
 */
function executePairing(value) {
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

module.exports = { validateOrigin, devOrigin, navigationDecision, shareableUrl, nativeCallbackUrl, isPrivateIPv4, executeOrigin, executePairing, executeNavigation };
