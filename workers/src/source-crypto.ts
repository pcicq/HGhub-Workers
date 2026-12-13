// 源插件加密协议宿主：对齐上游 src-tauri/src/source/crypto.rs 的对外 JS 契约。
// 上游在 Rust / QuickJS 内同步计算；浏览器 Web Crypto 全异步，无法满足插件的同步读取，
// 因此用 noble 纯 JS 在 Worker 内同步执行，插件经同源 /hg/source/crypto 同步 XHR 调用。
// 私钥只留在 Worker 模块内存里并暴露一次性 handle，不回传浏览器。
import { p256 } from "@noble/curves/nist.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { gcm } from "@noble/ciphers/aes.js";
import { json } from "./policy";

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

/** 兼容标准/URL-safe/无 padding 三种 Base64，对齐上游 decode_b64_flexible。 */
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

/** 按上游 BYTES_PLAINTEXT / BYTES_AAD / BYTES_TAG 的字段别名取字节。 */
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

function runCrypto(req: Record<string, unknown>): Record<string, unknown> {
  switch (String(req.op ?? "")) {
    case "ecdhP256Create": {
      // 防止长期存活的 isolate 累积私钥
      if (ephemeral.size > 256) ephemeral.clear();
      const priv = p256.utils.randomSecretKey();
      const handle = nextHandle++;
      ephemeral.set(handle, priv);
      const pub = p256.getPublicKey(priv, false); // 未压缩，对齐 ring compute_public_key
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
      if (!infos.length || infos.length > 8) {
        throw new Error("SRC_RUNTIME: invalid infos length (expected 1..=8)");
      }
      // noble 返回 33 字节压缩点（首字节 02/03），ring 的 agree_ephemeral 返回 32 字节 X 坐标
      const shared = p256.getSharedSecret(priv, peer).subarray(1);
      const keysB64 = infos.map((info) => toB64(hkdf(sha256, shared, salt, encoder.encode(info), 32)));
      return { keysB64 };
    }
    case "aes256GcmEncrypt": {
      const key = aesKey(req);
      const nonce = aesNonce(req);
      const plaintext = bytesField(
        req, ["plaintextB64Url", "plaintextB64", "plaintextHex", "plaintextUtf8"], MAX_INPUT,
      );
      const aad = bytesField(req, ["aadB64Url", "aadB64", "aadHex", "aadUtf8"], 8192);
      // noble 的密文 = 密文 || 16 字节 tag，与上游 aes_gcm_encrypt_any 一致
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
    case "base64Encode": {
      const bytes = encoder.encode(String(req.text ?? ""));
      return { b64: toB64(bytes), b64url: toB64Url(bytes) };
    }
    case "base64Decode": {
      return { text: decoder.decode(fromB64(req.b64, MAX_B64, "base64")) };
    }
    default:
      throw new Error(`SRC_RUNTIME: unsupported crypto op ${String(req.op ?? "")}`);
  }
}

/** 插件同步调用入口：POST /hg/source/crypto，返回 {ok, result} 或 {error}。 */
export async function handleSourceCrypto(request: Request): Promise<Response> {
  let req: Record<string, unknown>;
  try {
    req = await request.json() as Record<string, unknown>;
  } catch {
    return json({ error: "SRC_RUNTIME: invalid request" }, 400);
  }
  if (!req || typeof req !== "object") return json({ error: "SRC_RUNTIME: invalid request" }, 400);
  try {
    return json({ ok: true, result: runCrypto(req) });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
}
