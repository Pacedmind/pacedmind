/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { nativeCallbackUrl, validateOrigin, devOrigin, navigationDecision, shareableUrl, executeOrigin, readPairCode, executePairing, executeNavigation } = require("../navigation.cjs");
const origin = "https://app.pacedmind.com";

test("builds accept only a credential-free HTTPS origin", () => {
  assert.equal(validateOrigin(`${origin}/`), origin);
  for (const value of ["http://app.pacedmind.com", "https://me:secret@app.pacedmind.com", `${origin}/login`, `${origin}?token=secret`]) {
    assert.throws(() => validateOrigin(value));
  }
});

test("navigation cannot escape into native schemes or another origin's WebView", () => {
  assert.equal(navigationDecision(`${origin}/today`, origin), "internal");
  for (const value of ["https://app.pacedmind.com.evil.example/today", "https://elsewhere.example", "https://app.pacedmind.com:444/today"]) {
    assert.equal(navigationDecision(value, origin), "external");
  }
  for (const value of ["javascript:alert(1)", "file:///secret", "intent://anything", "data:text/html,hi", "http://app.pacedmind.com", "https://app.pacedmind.com@evil.example", "//evil.example"]) {
    assert.equal(navigationDecision(value, origin), "block");
  }
});

test("a development build's local origin is loopback HTTP with a port, and only it gets cleartext", () => {
  const dev = "http://localhost:4350";
  assert.equal(devOrigin(`${dev}/`), dev);
  assert.equal(devOrigin("http://127.0.0.1:4350"), "http://127.0.0.1:4350");
  for (const value of ["http://localhost", "http://192.168.1.5:4350", "https://localhost:4350", "http://a:b@localhost:4350", `${dev}/today`, `${dev}?x=1`, "", undefined]) {
    assert.equal(devOrigin(value), null);
  }
  assert.equal(navigationDecision(`${dev}/today`, dev), "internal");
  assert.equal(navigationDecision("https://app.pacedmind.com/today", dev), "external");
  for (const value of ["http://localhost:4351/today", "http://127.0.0.1:4350/today", "http://evil.example"]) {
    assert.equal(navigationDecision(value, dev), "block");
  }
});

test("sharing never exports authentication URLs, queries or fragments", () => {
  assert.equal(shareableUrl(`${origin}/today?task=P-1#token`, origin), `${origin}/today`);
  for (const value of [`${origin}/auth/callback?code=secret`, `${origin}/login`, `${origin}/settings/security`, "https://evil.example/today", `${origin}/today-elsewhere`]) {
    assert.equal(shareableUrl(value, origin), null);
  }
});

test("native sign-in returns only a PKCE code to the configured origin", () => {
  const result = new URL(nativeCallbackUrl("pacedmind://auth/callback?code=one-time-code&next=%2Flogin%2Fnew-password&via=google", origin));
  assert.equal(result.origin, origin);
  assert.equal(result.pathname, "/auth/callback");
  assert.equal(result.searchParams.get("code"), "one-time-code");
  assert.equal(result.searchParams.get("next"), "/login/new-password");
  assert.equal(result.searchParams.has("native"), false);
  assert.equal(result.searchParams.get("via"), "google");
  assert.ok(nativeCallbackUrl("pacedmind://auth/callback?error=cancelled", origin).startsWith(`${origin}/login?error=`));
  assert.equal(new URL(nativeCallbackUrl("pacedmind://auth/callback?code=valid&next=https://evil.example", origin)).searchParams.has("next"), false);
  for (const value of [
    "pacedmind://evil/callback?code=valid", "pacedmind://auth/elsewhere?code=valid", "pacedmind://auth:99/callback?code=valid",
    "pacedmind://attacker@auth/callback?code=valid", "pacedmind://auth/callback?code=a&code=b",
    "pacedmind://auth/callback?access_token=secret", "pacedmind://auth/callback?code=valid&refresh_token=secret",
    "pacedmind://auth/callback?code=valid&native=1", "pacedmind://auth/callback?code=valid#token", "pacedmind://auth/callback?error=madeup",
  ]) assert.equal(nativeCallbackUrl(value, origin), null);
});

test("Execute pairs only with a computer's private address and its pairing page", () => {
  const paired = executePairing("  http://192.168.1.5:3999/pair#token=ABCDEF123456 ");
  assert.deepEqual(paired, { origin: "http://192.168.1.5:3999", url: "http://192.168.1.5:3999/pair#token=ABCDEF123456" });
  assert.equal(executePairing("http://100.101.2.3:4000/pair#token=abcdef123456").origin, "http://100.101.2.3:4000");
  for (const value of [
    "https://192.168.1.5:3999/pair#token=ABCDEF123456", // T3 there speaks plain HTTP; https would be someone else
    "http://8.8.8.8:3999/pair#token=ABCDEF123456", "http://127.0.0.1:3999/pair#token=ABCDEF123456",
    "http://169.254.1.1:3999/pair#token=ABCDEF123456", "http://evil.example:3999/pair#token=ABCDEF123456",
    "http://192.168.1.5/pair#token=ABCDEF123456", "http://me:pw@192.168.1.5:3999/pair#token=ABCDEF123456",
    "http://192.168.1.5:3999/elsewhere#token=ABCDEF123456", "http://192.168.1.5:3999/pair?x=1#token=ABCDEF123456",
    "http://192.168.1.5:3999/pair#token=AB", "http://192.168.1.5:3999/pair#token=ABCDEF123456&next=x",
    "http://192.168.1.5:3999/pair#token=<script>", "http://172.32.0.1:3999/pair#token=ABCDEF123456", "not a link",
  ]) assert.equal(executePairing(value), null, value);
});

test("Execute pairs with the code a computer shows, as src/lib/pair-code.ts writes it", () => {
  // Made by the desktop's pairCode(): (100.101.2.3, 4321), (192.168.1.5, 3999), (10.0.12.34, 51234), (172.20.1.2, 1024).
  assert.deepEqual(readPairCode("LJ62SJW6ABCDEFGHJKLM"), { address: "100.101.2.3", port: 4321, secret: "ABCDEFGHJKLM" });
  assert.deepEqual(readPairCode("243AHMX23456789ABCD"), { address: "192.168.1.5", port: 3999, secret: "23456789ABCD" });
  assert.deepEqual(readPairCode("222SAQA6CZZZZZZZZZZZZ"), { address: "10.0.12.34", port: 51234, secret: "ZZZZZZZZZZZZ" });
  assert.deepEqual(readPairCode("4242J625QRSTUVWXYZ23"), { address: "172.20.1.2", port: 1024, secret: "QRSTUVWXYZ23" });
  // As shown (groups of four), pasted with spaces, dashes or in lower case.
  assert.deepEqual(executePairing(" lj62 sjw6-abcd efgh jklm "),
    { origin: "http://100.101.2.3:4321", url: "http://100.101.2.3:4321/pair#token=ABCDEFGHJKLM" });
  assert.equal(executePairing("243A HMX2 3456 789A BCD").origin, "http://192.168.1.5:3999");
  for (const value of ["", "ABCDEFGHJKLM", "LJ62SJW6ABCDEFGHJKL0", "LJ62SJWABCDEFGHJKLM", "LJ62SJW6ABCDEFGHJKLM!", "OOOOOOOOOOOOOOOOOOOO"]) {
    assert.equal(executePairing(value), null, value);
  }
});

test("the Execute view stays on its paired computer", () => {
  const paired = executeOrigin("http://192.168.1.5:3999");
  assert.equal(paired, "http://192.168.1.5:3999");
  assert.equal(executeNavigation("http://192.168.1.5:3999/#/thread/1", paired), "internal");
  assert.equal(executeNavigation("https://github.com/pingdotgg/t3code", paired), "external");
  for (const value of ["http://192.168.1.6:3999/", "http://192.168.1.5:4000/", "javascript:alert(1)", "file:///etc", "intent://x", "http://me:pw@192.168.1.5:3999/"]) {
    assert.equal(executeNavigation(value, paired), "block", value);
  }
  assert.equal(executeOrigin("http://192.168.1.5:3999/path"), "http://192.168.1.5:3999");
  assert.equal(executeOrigin("http://10.0.0.1"), null);
});

test("a pairing sealed through the account gives the computer's origins, its tailnet's first", () => {
  const { sealedPairing, pairUrl } = require("../navigation.cjs");
  assert.deepEqual(sealedPairing({ code: "Abc_123-xyz", port: 4321, addresses: ["192.168.1.5", "100.101.2.3", "192.168.1.5"] }),
    { code: "Abc_123-xyz", origins: ["http://100.101.2.3:4321", "http://192.168.1.5:4321"] });
  assert.equal(pairUrl("http://100.101.2.3:4321", "a b"), "http://100.101.2.3:4321/pair#token=a%20b");
  for (const bad of [null, "x", { code: "short", port: 4321, addresses: ["10.0.0.2"] }, { code: "Abc_123-xyz", port: 80, addresses: ["10.0.0.2"] },
    { code: "Abc_123-xyz", port: 4321, addresses: ["8.8.8.8"] }, { code: "Abc_123-xyz", port: 4321, addresses: "10.0.0.2" },
    { code: "Abc 123 xyz", port: 4321, addresses: ["10.0.0.2"] }, { code: "Abc_123-xyz", port: "4321", addresses: ["10.0.0.2"] }]) {
    assert.equal(sealedPairing(bad), null, JSON.stringify(bad));
  }
});
