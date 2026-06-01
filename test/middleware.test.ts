import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { pivx402 } from "../src/middleware";
import { InMemoryNonceStore } from "../src/nonce-store";
import {
  decodeRequirements,
  encodeProof,
  HEADER_PAYMENT,
  HEADER_PAYMENT_REQUIRED,
  MAX_PAYMENT_HEADER_BYTES,
} from "../src/headers";
import type { PivxBackend } from "../src/backends";
import type { PaymentProof, TxInfo } from "../src/types";

const PAY_TO = "D7VFeM7zPVtjwoTW1cD5BdQ6ERSXNXtBYK";

function paidTx(txid: string, nonce: string, amount = "0.01000000"): TxInfo {
  return {
    txid,
    confirmations: 3,
    outputs: [
      { value: amount, address: PAY_TO, opReturnText: null },
      { value: null, address: null, opReturnText: nonce },
    ],
  };
}

interface Harness {
  url: string;
  close: () => Promise<void>;
}

async function startApp(backend: PivxBackend, opts: { nonceStore?: InMemoryNonceStore } = {}): Promise<Harness> {
  const app = express();
  const captured: { ctx?: unknown } = {};
  app.get(
    "/cat",
    pivx402({
      backend,
      network: "pivx-mainnet",
      minConfirmations: 1,
      price: { amount: "0.01", payTo: PAY_TO, description: "test" },
      nonceStore: opts.nonceStore,
    }),
    (req, res) => {
      captured.ctx = req.pivx402;
      res.json({ ok: true, ctx: req.pivx402 });
    },
  );
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/cat`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("middleware: returns 402 with X-Payment-Required envelope when no proof present", async () => {
  const backend: PivxBackend = { async getTransaction() { return null; } };
  const { url, close } = await startApp(backend);
  try {
    const res = await fetch(url);
    assert.equal(res.status, 402);
    const header = res.headers.get(HEADER_PAYMENT_REQUIRED.toLowerCase());
    assert.ok(header, "X-Payment-Required header missing");
    const env = decodeRequirements(header!);
    assert.equal(env.x402Version, 1);
    assert.equal(env.accepts.length, 1);
    assert.equal(env.accepts[0].payTo, PAY_TO);
    assert.equal(env.accepts[0].maxAmountRequired, "0.01");
    assert.equal(env.accepts[0].resource, "/cat");
    assert.match(env.accepts[0].nonce, /^[0-9a-f]{32}$/);
  } finally {
    await close();
  }
});

test("middleware: malformed base64 X-Payment yields 400", async () => {
  const backend: PivxBackend = { async getTransaction() { return null; } };
  const { url, close } = await startApp(backend);
  try {
    const res = await fetch(url, { headers: { [HEADER_PAYMENT]: "@@@not-base64@@@" } });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "malformed_payment_header");
  } finally {
    await close();
  }
});

test("middleware: structurally-invalid proof (missing fields) yields 400", async () => {
  const backend: PivxBackend = { async getTransaction() { return null; } };
  const { url, close } = await startApp(backend);
  try {
    // valid base64+JSON but missing payload — must NOT 500.
    const bad = Buffer.from(JSON.stringify({ x402Version: 1, scheme: "pivx-transparent" }), "utf8").toString("base64");
    const res = await fetch(url, { headers: { [HEADER_PAYMENT]: bad } });
    assert.equal(res.status, 400);
  } finally {
    await close();
  }
});

test("middleware: proof with a non-hex txid yields 400", async () => {
  const backend: PivxBackend = { async getTransaction() { return null; } };
  const { url, close } = await startApp(backend);
  try {
    const proof = {
      x402Version: 1,
      scheme: "pivx-transparent",
      network: "pivx-mainnet",
      payload: { txid: "not-a-real-txid", nonce: "deadbeefcafebabe0000000000000001" },
    };
    const enc = Buffer.from(JSON.stringify(proof), "utf8").toString("base64");
    const res = await fetch(url, { headers: { [HEADER_PAYMENT]: enc } });
    assert.equal(res.status, 400);
  } finally {
    await close();
  }
});

test("middleware: oversized X-Payment yields 400 (DoS guard)", async () => {
  const backend: PivxBackend = { async getTransaction() { return null; } };
  const { url, close } = await startApp(backend);
  try {
    const huge = "A".repeat(MAX_PAYMENT_HEADER_BYTES + 1);
    const res = await fetch(url, { headers: { [HEADER_PAYMENT]: huge } });
    assert.equal(res.status, 400);
  } finally {
    await close();
  }
});

test("middleware: valid proof returns 200 and attaches req.pivx402", async () => {
  // Step 1: GET to obtain a nonce.
  let issuedNonce = "";
  const txid = "a".repeat(64);
  const backend: PivxBackend = {
    async getTransaction(_id) {
      return paidTx(txid, issuedNonce);
    },
  };
  const { url, close } = await startApp(backend);
  try {
    const first = await fetch(url);
    assert.equal(first.status, 402);
    const env = decodeRequirements(first.headers.get(HEADER_PAYMENT_REQUIRED.toLowerCase())!);
    issuedNonce = env.accepts[0].nonce;

    const proof: PaymentProof = {
      x402Version: 1,
      scheme: "pivx-transparent",
      network: "pivx-mainnet",
      payload: { txid, nonce: issuedNonce },
    };
    const paid = await fetch(url, { headers: { [HEADER_PAYMENT]: encodeProof(proof) } });
    assert.equal(paid.status, 200);
    const body = (await paid.json()) as { ok: boolean; ctx: { txid: string; nonce: string; payTo: string } };
    assert.equal(body.ok, true);
    assert.equal(body.ctx.txid, txid);
    assert.equal(body.ctx.nonce, issuedNonce);
    assert.equal(body.ctx.payTo, PAY_TO);
  } finally {
    await close();
  }
});

test("middleware: backend RPC error becomes retryable 402, not 500", async () => {
  const backend: PivxBackend = {
    async getTransaction() {
      throw new Error("pivxd is on fire");
    },
  };
  const { url, close } = await startApp(backend);
  try {
    const first = await fetch(url);
    const env = decodeRequirements(first.headers.get(HEADER_PAYMENT_REQUIRED.toLowerCase())!);
    const proof: PaymentProof = {
      x402Version: 1,
      scheme: "pivx-transparent",
      network: "pivx-mainnet",
      payload: { txid: "b".repeat(64), nonce: env.accepts[0].nonce },
    };
    const res = await fetch(url, { headers: { [HEADER_PAYMENT]: encodeProof(proof) } });
    assert.equal(res.status, 402);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? "", /tx_not_found/);
  } finally {
    await close();
  }
});

test("middleware: replay across two routes sharing a nonceStore is rejected", async () => {
  // Regression test for the cross-route replay note in the README.
  const txid = "c".repeat(64);
  let issuedNonce = "";
  const backend: PivxBackend = {
    async getTransaction() {
      return paidTx(txid, issuedNonce);
    },
  };
  const shared = new InMemoryNonceStore();
  const app = express();
  const handler = pivx402({
    backend,
    network: "pivx-mainnet",
    minConfirmations: 1,
    price: { amount: "0.01", payTo: PAY_TO },
    nonceStore: shared,
  });
  const handler2 = pivx402({
    backend,
    network: "pivx-mainnet",
    minConfirmations: 1,
    price: { amount: "0.01", payTo: PAY_TO },
    nonceStore: shared,
  });
  app.get("/a", handler, (_req, res) => res.json({ route: "a" }));
  app.get("/b", handler2, (_req, res) => res.json({ route: "b" }));
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const first = await fetch(`http://127.0.0.1:${port}/a`);
    issuedNonce = decodeRequirements(first.headers.get(HEADER_PAYMENT_REQUIRED.toLowerCase())!).accepts[0].nonce;
    const proof: PaymentProof = {
      x402Version: 1,
      scheme: "pivx-transparent",
      network: "pivx-mainnet",
      payload: { txid, nonce: issuedNonce },
    };
    const enc = encodeProof(proof);
    const okA = await fetch(`http://127.0.0.1:${port}/a`, { headers: { [HEADER_PAYMENT]: enc } });
    assert.equal(okA.status, 200);
    const okB = await fetch(`http://127.0.0.1:${port}/b`, { headers: { [HEADER_PAYMENT]: enc } });
    assert.equal(okB.status, 402);
    const body = (await okB.json()) as { error?: string };
    assert.match(body.error ?? "", /nonce_replayed/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
