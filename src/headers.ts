import type { PaymentProof, PaymentRequiredEnvelope, Network, Scheme } from "./types";

export const HEADER_PAYMENT_REQUIRED = "X-Payment-Required";
export const HEADER_PAYMENT = "X-Payment";

/**
 * Hard cap on the base64-encoded X-Payment header. A valid proof is ~200 bytes;
 * 8KB leaves comfortable headroom while bounding what we'll decode and parse.
 */
export const MAX_PAYMENT_HEADER_BYTES = 8 * 1024;

function b64encode(json: unknown): string {
  return Buffer.from(JSON.stringify(json), "utf8").toString("base64");
}

function b64decode<T>(value: string): T {
  return JSON.parse(Buffer.from(value, "base64").toString("utf8")) as T;
}

export function encodeRequirements(env: PaymentRequiredEnvelope): string {
  return b64encode(env);
}

export function decodeRequirements(header: string): PaymentRequiredEnvelope {
  return b64decode<PaymentRequiredEnvelope>(header);
}

export function encodeProof(proof: PaymentProof): string {
  return b64encode(proof);
}

const VALID_SCHEMES: ReadonlySet<Scheme> = new Set(["pivx-transparent", "pivx-shield"]);
const VALID_NETWORKS: ReadonlySet<Network> = new Set([
  "pivx-mainnet",
  "pivx-testnet",
  "pivx-regtest",
]);

/**
 * Decode and validate an X-Payment header. Throws on:
 *   - oversized input (> MAX_PAYMENT_HEADER_BYTES)
 *   - invalid JSON
 *   - wrong shape (missing/typed-wrong fields, unknown scheme/network)
 *
 * Callers should treat any throw as a 400-class client error.
 */
export function decodeProof(header: string): PaymentProof {
  if (header.length > MAX_PAYMENT_HEADER_BYTES) {
    throw new Error(`X-Payment header exceeds ${MAX_PAYMENT_HEADER_BYTES} bytes`);
  }
  const parsed = b64decode<unknown>(header);
  if (!isPaymentProof(parsed)) {
    throw new Error("malformed payment proof");
  }
  return parsed;
}

function isPaymentProof(v: unknown): v is PaymentProof {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  if (p.x402Version !== 1) return false;
  if (typeof p.scheme !== "string" || !VALID_SCHEMES.has(p.scheme as Scheme)) return false;
  if (typeof p.network !== "string" || !VALID_NETWORKS.has(p.network as Network)) return false;
  if (!p.payload || typeof p.payload !== "object") return false;
  const payload = p.payload as Record<string, unknown>;
  // PIVX txids are 32-byte hashes: exactly 64 hex chars. Rejecting anything
  // else here keeps malformed ids from reaching the backend RPC/explorer.
  if (typeof payload.txid !== "string" || !/^[0-9a-fA-F]{64}$/.test(payload.txid)) return false;
  if (typeof payload.nonce !== "string" || payload.nonce.length === 0) return false;
  return true;
}
