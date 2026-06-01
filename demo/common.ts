import {
  ExplorerBackend,
  NodeRpcBackend,
  type Network,
  type PivxBackend,
  type Scheme,
} from "../src";

export function networkFromEnv(v: string | undefined): Network {
  switch (v) {
    case "mainnet": case undefined: case "": return "pivx-mainnet";
    case "testnet": return "pivx-testnet";
    case "regtest": return "pivx-regtest";
    default: return v as Network;
  }
}

export interface MakeBackendOptions {
  /** If pivx-shield, an explorer cannot decrypt outputs — we require an RPC URL. */
  scheme?: Scheme;
}

export function makeBackend(opts: MakeBackendOptions = {}): PivxBackend {
  if (process.env.PIVX_RPC_URL) {
    return new NodeRpcBackend({
      url: process.env.PIVX_RPC_URL,
      username: process.env.PIVX_RPC_USER,
      password: process.env.PIVX_RPC_PASSWORD,
    });
  }
  if (opts.scheme === "pivx-shield") {
    throw new Error(
      "pivx-shield requires PIVX_RPC_URL (an explorer cannot decrypt shielded outputs)",
    );
  }
  const explorer = process.env.PIVX_EXPLORER_URL ?? "https://explorer.duddino.com";
  return new ExplorerBackend({ baseUrl: explorer });
}
