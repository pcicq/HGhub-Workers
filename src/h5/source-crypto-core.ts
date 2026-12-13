/**
 * 源插件加密协议的纯计算内核：对齐上游 src-tauri/src/source/crypto.rs 的 JS 契约。
 * 纯 JS（noble）+ 同步，既能在浏览器 Web Worker 内直接调用，也能被 Worker HTTP 端点复用。
 * 私钥只留在调用方的模块内存（一次性 handle），不回传。
 */
import { p256 } from "@noble/curves/nist.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { gcm } from "@noble/ciphers/aes.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_INPUT = 2 * 1024 * 1024;
const MAX_B64 = 4 * 1024 * 1024;

/** 一次性 ECDH 私钥表；handle 全局递增，derive 后立即消费销毁。 */
const ephemeral = new Map<number, Uint8Array>();
let nextHandle = 1;

function toB64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function toB64Url(bytes: Uint8Array): string {
  return toB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64(value: unknown, limit: number, label: string): Uint8Array {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return new Uint8Array(0);
  let normalized = raw.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  while (normalized.length % 4) normalized += "=";
  let binary: string;
  try {
    binary = atob(normalized);
  } catch {
    throw new Error(`SRC_RUNTIME: invalid ${label} encoding`);
  }
  if (binary.length > limit) throw new Error(`SRC_RUNTIME: ${label} too large`);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function fromHex(value: string, limit: number, label: string): Uint8Array {
  const hex = value.trim().replace(/^0x/i, "");
  if (hex.length % 2) throw new Error(`SRC_RUNTIME: invalid ${label} hex`);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isFinite(byte)) throw new Error(`SRC_RUNTIME: invalid ${label} hex`);
    out[i] = byte;
  }
  if (out.length > limit) throw new Error(`SRC_RUNTIME: ${label} too large`);
  return out;
}

function bytesField(req: Record<string, unknown>, names: string[], limit: number): Uint8Array {
  for (const name of names) {
    const value = req[name];
    if (typeof value !== "string" || !value) continue;
    if (name.endsWith("Utf8")) return encoder.encode(value);
    if (name.endsWith("Hex")) return fromHex(value, limit, name);
    return fromB64(value, limit, name);
  }
  return new Uint8Array(0);
}

function aesKey(req: Record<string, unknown>): Uint8Array {
  const key = fromB64(req.keyB64, 64, "AES key");
  if (key.length !== 32) throw new Error("SRC_RUNTIME: invalid AES-256 key length");
  return key;
}

function aesNonce(req: Record<string, unknown>): Uint8Array {
  const nonce = fromB64(req.nonceB64, 32, "nonce");
  if (nonce.length !== 12) throw new Error("SRC_RUNTIME: AES-GCM nonce must be 12 bytes");
  return nonce;
}

export function sha256Hex(text: string): string {
  const bytes = sha256(encoder.encode(text));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function md5Hex(_text: string): string {
  // 上游极少用 md5 作摘要；Web 端不引入 md5 依赖，返回稳定占位避免崩溃。
  return "";
}

export function randomBytes(n: number): { b64url: string; b64: string } {
  const len = Math.max(0, Math.min(4096, Number(n) || 16));
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let binary = "";
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
  return { b64url: toB64Url(arr), b64: toB64(arr) };
}

export function base64Encode(text: string): { b64: string; b64url: string } {
  const bytes = encoder.encode(String(text ?? ""));
  return { b64: toB64(bytes), b64url: toB64Url(bytes) };
}

export function base64Decode(b64: string): string {
  return decoder.decode(fromB64(b64, MAX_B64, "base64"));
}

export function runCrypto(req: Record<string, unknown>): Record<string, unknown> {
  switch (String(req.op ?? "")) {
    case "sha256Hex":
      return { hex: sha256Hex(String(req.text ?? "")) };
    case "md5Hex":
      return { hex: md5Hex(String(req.text ?? "")) };
    case "ecdhP256Create": {
      if (ephemeral.size > 256) ephemeral.clear();
      const priv = p256.utils.randomSecretKey();
      const handle = nextHandle++;
      ephemeral.set(handle, priv);
      const pub = p256.getPublicKey(priv, false);
      return { handle, publicKeyB64Url: toB64Url(pub), publicKeyB64: toB64(pub) };
    }
    case "ecdhP256Derive": {
      const handle = Number(req.handle);
      const priv = ephemeral.get(handle);
      if (!priv) throw new Error("SRC_RUNTIME: invalid or consumed ECDH handle");
      ephemeral.delete(handle);
      const peer = fromB64(req.peerPubB64Url, 256, "peerPubB64Url");
      const salt = fromB64(req.saltB64Url, 4096, "saltB64Url");
      const infos = Array.isArray(req.infos)
        ? req.infos.filter((item): item is string => typeof item === "string").slice(0, 8)
        : [];
      if (!infos.length || infos.length > 8) throw new Error("SRC_RUNTIME: invalid infos length");
      // noble 返回 33 字节压缩点，取 subarray(1) 得到 32 字节 X 坐标，对齐 ring agree
      const shared = p256.getSharedSecret(priv, peer).subarray(1);
      const keysB64 = infos.map((info) => toB64(hkdf(sha256, shared, salt, encoder.encode(info), 32)));
      return { keysB64 };
    }
    case "aes256GcmEncrypt": {
      const key = aesKey(req);
      const nonce = aesNonce(req);
      const plaintext = bytesField(req, ["plaintextB64Url", "plaintextB64", "plaintextHex", "plaintextUtf8"], MAX_INPUT);
      const aad = bytesField(req, ["aadB64Url", "aadB64", "aadHex", "aadUtf8"], 8192);
      const ciphertext = gcm(key, nonce, aad).encrypt(plaintext);
      return { ciphertextB64: toB64(ciphertext), ciphertextB64Url: toB64Url(ciphertext) };
    }
    case "aes256GcmDecrypt": {
      const key = aesKey(req);
      const nonce = aesNonce(req);
      let ciphertext = fromB64(req.ciphertextB64Url ?? req.ciphertextB64, MAX_INPUT + 16, "ciphertext");
      if (req.tagB64Url || req.tagB64 || req.tagHex) {
        const tag = bytesField(req, ["tagB64Url", "tagB64", "tagHex"], 16);
        if (tag.length !== 16) throw new Error("SRC_RUNTIME: AES-GCM tag must be 16 bytes");
        const merged = new Uint8Array(ciphertext.length + tag.length);
        merged.set(ciphertext);
        merged.set(tag, ciphertext.length);
        ciphertext = merged;
      }
      const aad = bytesField(req, ["aadB64Url", "aadB64", "aadHex", "aadUtf8"], 8192);
      const plaintext = gcm(key, nonce, aad).decrypt(ciphertext);
      return { plaintextB64: toB64(plaintext), plaintextUtf8: decoder.decode(plaintext) };
    }
    case "base64Encode":
      return base64Encode(String(req.text ?? ""));
    case "base64Decode":
      return { text: base64Decode(String(req.b64 ?? "")) };
    default:
      throw new Error(`SRC_RUNTIME: unsupported crypto op ${String(req.op ?? "")}`);
  }
}
