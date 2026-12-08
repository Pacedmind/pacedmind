/* eslint-disable @typescript-eslint/no-require-imports */
const { x25519 } = require("@noble/curves/ed25519");
const { hkdf } = require("@noble/hashes/hkdf");
const { sha256 } = require("@noble/hashes/sha2");
const { gcm } = require("@noble/ciphers/aes");

/*
 * The phone's half of pairing through the account (src/server/execute/pairing.ts seals, this opens): the phone makes
 * an X25519 key for one request and keeps it in memory; the computer asked seals T3's one-time pairing code to it with
 * an ephemeral X25519 key, HKDF-SHA256 (salt: the request's id; info: the label, its ephemeral key, the phone's key)
 * and AES-256-GCM with the request's id as additional data: [ephemeral 32][iv 12][ciphertext][tag 16], base64url.
 * Plain JavaScript (Hermes has no WebCrypto); the random bytes come from the caller (expo-crypto on the phone).
 */

const INFO = "PacedMind Execute pairing v1";
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function toBase64Url(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64[n & 63];
  }
  return out;
}

function fromBase64Url(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error("Not base64url");
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const c of text) {
    value = (value << 6) | B64.indexOf(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 255;
    }
  }
  return out;
}

const ascii = (text) => Uint8Array.from(text, (c) => {
  const code = c.charCodeAt(0);
  if (code > 127) throw new Error("Not ASCII");
  return code;
});

/** UTF-8 to text (Hermes has TextEncoder but not always TextDecoder). */
function utf8(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i++];
    let code = b;
    if (b >= 0xf0) code = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
    else if (b >= 0xe0) code = ((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
    else if (b >= 0xc0) code = ((b & 31) << 6) | (bytes[i++] & 63);
    out += String.fromCodePoint(code);
  }
  return out;
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** A key pair for one request, from 32 random bytes: the private key stays with the caller, the public one is sent. */
function pairKey(random) {
  if (!(random instanceof Uint8Array) || random.length !== 32) throw new Error("Needs 32 random bytes");
  const privateKey = random.slice();
  return { privateKey, publicKey: toBase64Url(x25519.getPublicKey(privateKey)) };
}

/** Opens what the computer sealed for this key and request; throws for anything else. */
function unseal(id, privateKey, sealed) {
  const raw = fromBase64Url(sealed);
  if (raw.length < 32 + 12 + 16 + 2) throw new Error("Too short");
  const eph = raw.subarray(0, 32);
  const iv = raw.subarray(32, 44);
  const shared = x25519.getSharedSecret(privateKey, eph);
  const recipient = x25519.getPublicKey(privateKey);
  const key = hkdf(sha256, shared, ascii(id), concat(ascii(INFO), eph, recipient), 32);
  const plain = gcm(key, iv, ascii(id)).decrypt(raw.subarray(44));
  return JSON.parse(utf8(plain));
}

module.exports = { pairKey, unseal, toBase64Url, fromBase64Url };
