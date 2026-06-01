# Changelog

All notable changes to this project are documented here. This project adheres
to [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-05-22

First stable release. The transparent and shielded payment flows, the Express
middleware, the verifier, and the node-rpc/explorer backends are considered
stable; breaking changes will bump the major version from here.

### Added
- Strict validation of decoded `X-Payment` proofs (`decodeProof`): unknown
  scheme/network, missing or empty `txid`/`nonce`, and non-object payloads are
  now rejected before reaching the verifier (previously could surface as a 500).
- `MAX_PAYMENT_HEADER_BYTES` (8 KB) cap on the `X-Payment` header to bound the
  work done on untrusted input.
- `decodeProof` now requires `txid` to be a 64-char hex string, rejecting
  malformed ids before they reach the backend RPC/explorer.
- Middleware integration test suite (`test/middleware.test.ts`) covering 402
  issuance, malformed/oversized/structurally-invalid proofs, successful
  verification with `req.pivx402` context, the backend-error retryable-402 path,
  and cross-route replay protection with a shared `nonceStore`.

### Changed
- `NodeRpcBackend.viewShieldedTransaction` now issues `viewshieldtransaction`
  and `getrawtransaction` in parallel, roughly halving shielded-verify latency.
- `InMemoryNonceStore` sweeps expired nonces at most once per 60s instead of on
  every `claim()`, removing per-request O(n) work under load.
- `pay-cli` validates that the server-issued nonce is hex before splicing it
  into the `pivx-tx` OP_RETURN argument.
- Verifier scheme dispatch uses an exhaustive `switch` with `assertNever`.
- Demo servers share `networkFromEnv`/`makeBackend` via `demo/common.ts`.

### Documentation
- Documented that multiple `pivx402()` middlewares sharing a `payTo` must share
  a single `nonceStore` instance to prevent cross-route replay (README +
  `MiddlewareOptions` JSDoc).
- Documented the front-running / unauthenticated-proof caveat for transparent
  payments and its mitigations (README, Production deployment).
