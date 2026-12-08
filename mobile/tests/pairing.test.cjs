/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { pairKey, unseal, toBase64Url, fromBase64Url } = require("../pairing-crypto.cjs");

// The computer's side, as src/server/execute/pairing.ts seals with Node's crypto.
const INFO = Buffer.from("PacedMind Execute pairing v1");
const rawPublic = (k) => Buffer.from(k.export({ format: "jwk" }).x ?? "", "base64url");
const publicFrom = (x) => crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x }, format: "jwk" });
const keyFor = (shared, id, ephemeral, recipient) =>
  Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.from(id), Buffer.concat([INFO, ephemeral, recipient]), 32));
function seal(id, recipient, payload) {
  const them = publicFrom(recipient);
  const ephemeral = crypto.generateKeyPairSync("x25519");
  const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: them });
  const eph = rawPublic(ephemeral.publicKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFor(shared, id, eph, rawPublic(them)), iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([eph, iv, body, cipher.getAuthTag()]).toString("base64url");
}

test("base64url matches Node's", () => {
  for (const n of [0, 1, 2, 3, 31, 32, 33, 100]) {
    const bytes = crypto.randomBytes(n);
    assert.equal(toBase64Url(new Uint8Array(bytes)), bytes.toString("base64url"));
    assert.deepEqual(Buffer.from(fromBase64Url(bytes.toString("base64url"))), bytes);
  }
  assert.throws(() => fromBase64Url("a+b/"));
});

test("the phone opens what the computer sealed to its key, and nothing else", () => {
  const { privateKey, publicKey } = pairKey(new Uint8Array(crypto.randomBytes(32)));
  assert.match(publicKey, /^[A-Za-z0-9_-]{43}$/);
  const id = crypto.randomUUID();
  const payload = { code: "Abc_123-xyz", port: 4321, addresses: ["100.101.2.3", "192.168.1.5"] };
  const sealed = seal(id, publicKey, payload);
  assert.deepEqual(unseal(id, privateKey, sealed), payload);
  // Another request's id, another key, or a changed byte: refused.
  assert.throws(() => unseal(crypto.randomUUID(), privateKey, sealed));
  assert.throws(() => unseal(id, pairKey(new Uint8Array(crypto.randomBytes(32))).privateKey, sealed));
  const raw = Buffer.from(sealed, "base64url");
  raw[50] ^= 1;
  assert.throws(() => unseal(id, privateKey, raw.toString("base64url")));
  assert.throws(() => unseal(id, privateKey, "short"));
});

test("Node's X25519 agrees with the phone's public key", () => {
  const random = crypto.randomBytes(32);
  const { publicKey } = pairKey(new Uint8Array(random));
  const node = crypto.createPrivateKey({ key: { kty: "OKP", crv: "X25519", d: random.toString("base64url"), x: publicKey }, format: "jwk" });
  assert.equal(rawPublic(crypto.createPublicKey(node)).toString("base64url"), publicKey);
});
