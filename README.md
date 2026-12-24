# Soroban TTL Sentinel

[![Soroban TTL Sentinel CI](https://github.com/Pythagoras-x/soroban-ttl-sentinel/actions/workflows/ci.yml/badge.svg)](https://github.com/Pythagoras-x/soroban-ttl-sentinel/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Stellar Soroban](https://img.shields.io/badge/Stellar-Soroban%20State%20Archival-F59E0B.svg)](https://developers.stellar.org/docs/learn/encyclopedia/storage/state-archival)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg)](packages/core)

**Soroban TTL Sentinel** (`soroban-ttl-sentinel`) is an operational reliability suite for Stellar's **Soroban** smart contract platform. It provides **live State-Archival TTL monitoring**, **XLM state-rent forecasting**, **Slack / Discord / webhook alerting**, an **automated `ExtendFootprintTTL` & `RestoreFootprint` keeper**, a **CLI daemon**, and a **live browser dashboard**.

---

## Table of Contents

- [Why State-Archival Tooling Matters on Soroban](#why-state-archival-tooling-matters-on-soroban)
- [System Architecture](#system-architecture)
- [CLI Reference (`@soroban-sentinel/cli`)](#cli-reference-soroban-sentinelcli)
- [Core SDK Reference (`@soroban-sentinel/core`)](#core-sdk-reference-soroban-sentinelcore)
- [Configuration Reference (`sentinel.config.json`)](#configuration-reference-sentinelconfigjson)
- [Live Web Dashboard (`@soroban-sentinel/dashboard`)](#live-web-dashboard-soroban-sentineldashboard)
- [Monorepo Structure](#monorepo-structure)
- [Quickstart & Testing](#quickstart--testing)
- [Security Best Practices](#security-best-practices)
- [Roadmap](#roadmap)
- [License](#license)

---

## Why State-Archival Tooling Matters on Soroban

Unlike EVM blockchains where contract bytecode and storage persist indefinitely, **Soroban enforces State Archival (TTL)**. Every contract entry has a `liveUntilLedgerSeq` expiration ledger:

| Entry Type | Durability | When TTL Expires | Operational Impact |
|---|---|---|---|
| **Contract Instance** | Persistent | Archived from hot ledger | All contract calls fail until `RestoreFootprint` is submitted |
| **WASM Bytecode** | Persistent | Archived from hot ledger | Every contract referencing that WASM hash halts |
| **Persistent Storage** | Persistent | Archived from hot ledger | User vaults, escrows, or config keys become inaccessible until restored |
| **Temporary Storage** | Temporary | **Permanently deleted** | Nonces, caches, or short-lived state are purged and cannot be restored |

Production DeFi, PayFi, and RWA protocols need continuous visibility into remaining ledgers, predictable XLM state-rent budgets, and automated `ExtendFootprintTTL` renewals before critical entries expire.

---

## System Architecture

```mermaid
flowchart LR
    RPC["Soroban RPC (Testnet / Mainnet)"] -->|"getLatestLedger + getLedgerEntries"| Inspector["SorobanTtlInspector (@soroban-sentinel/core)"]
    Inspector --> Forecaster["State-Rent Forecaster (30/90/180/365d)"]
    Inspector --> Alerter["AlertDispatcher (Slack / Discord / Webhook)"]
    Inspector --> Keeper["SorobanTtlKeeper (ExtendFootprintTTL / RestoreFootprint)"]
    Inspector --> CLI["@soroban-sentinel/cli (inspect / forecast / extend / watch)"]
    Inspector --> Web["@soroban-sentinel/dashboard (Live React UI)"]
```

### Watch Daemon & Auto-Keeper Flow

```mermaid
sequenceDiagram
    participant W as watch Daemon
    participant R as Soroban RPC
    participant A as AlertDispatcher
    participant K as SorobanTtlKeeper

    W->>R: getLatestLedger() + getLedgerEntries(instance, wasm, customKeys)
    R-->>W: liveUntilLedgerSeq + XDR byte sizes
    W->>W: Classify health (healthy / warning / critical / archived)
    alt Status != healthy
        W->>A: dispatch(report, targets) [with cooldown deduplication]
        A-->>W: Slack / Discord / Webhook delivery status
    end
    alt keeper.enabled && autoExtend
        W->>K: extendEntries(warning + critical keys, extendToLedgers)
        K->>R: prepareTransaction(ExtendFootprintTTL) + sendTransaction()
    end
```

---

## CLI Reference (`@soroban-sentinel/cli`)

Source: [`packages/cli/src/`](packages/cli/src)

### Commands

| Command | Description |
|---|---|
| `inspect <contractId>` | Queries live TTL of Contract Instance, WASM Bytecode, and optional storage keys |
| `forecast <contractId>` | Inspects contract entries and projects XLM state-rent costs over custom day horizons |
| `discover <contractId>` | Scans paginated RPC, Horizon full-history, Mercury GraphQL, or custom HTTP indexers to discover active `persistent` / `temporary` storage keys |
| `extend <contractId>` | Builds, simulates (`--dry-run`), or signs & submits batched `ExtendFootprintTTL` transactions |
| `restore <contractId>` | Builds, simulates (`--dry-run`), or signs & submits `RestoreFootprint` for archived persistent/instance/WASM entries |
| `watch` | Runs a continuous (or `--once`) monitor loop with webhook alerts, optional `/metrics` & `/healthz`, and auto-keeper |
| `init` | Writes a starter `sentinel.config.json` in the current directory (`--force` to overwrite) |

### CLI Flags

| Flag | Default | Description |
|---|---|---|
| `--network <testnet\|mainnet>` | `testnet` | Target Stellar network preset |
| `--network-passphrase <str>` | Network default | Custom Stellar network passphrase (e.g. Futurenet or standalone) |
| `--rpc <url>` | Network default | Custom Soroban RPC endpoint (`http://` supported for local nodes) |
| `--keys <spec,...>` | `""` | Comma-separated custom storage keys: `<persistent\|temporary>:<symbol\|string\|u32\|u64\|i128\|bytes\|address\|vec\|xdr>:<value>` |
| `--auto-discover` | `false` | Auto-discover contract storage keys via `--indexer` and merge with `--keys` |
| `--indexer <provider>` | `rpc` | Key discovery provider: `rpc`, `horizon`, `mercury`, or `http` (use `mercury`/`http` for high-traffic Mainnet contracts) |
| `--indexer-url <url>` | — | Custom indexer endpoint URL (required for `mercury` and `http`) |
| `--account <G...>` | — | Optional Stellar `G...` account ID to scope Horizon `/accounts/{id}/transactions` scans |
| `--max-pages <n>` | `10` | Maximum pagination pages for key discovery |
| `--max-keys <n>` | `1000` | Maximum unique keys to discover per contract |
| `--wasm-hash <hex>` | — | Known WASM hash fallback when the contract instance itself is archived |
| `--horizons <days,...>` | `30,90,180,365` | Rent forecast horizons in days |
| `--extend-to <ledgers>` | `518400` | Target TTL extension in ledgers (~30 days at 17,280 ledgers/day) |
| `--max-fee <stroops>` | — | Maximum fee per batch transaction in stroops (aborts if simulated fee exceeds cap) |
| `--source <G...>` | — | Source Stellar public key for `extend` / `restore` transaction |
| `--secret <S...>` | — | Optional secret key to sign and submit (falls back to `SOROBAN_KEEPER_SECRET`; omit with `--dry-run`) |
| `--dry-run` | `false` | Simulate `ExtendFootprintTTL` / `RestoreFootprint` and return fee + unsigned XDR without submitting |
| `--config <path>` | `sentinel.config.json` | Config file path for `watch` |
| `--interval <seconds>` | `300` | Polling interval for `watch` |
| `--metrics-port <port>` | — | Expose Prometheus `/metrics` and `/healthz` HTTP server during `watch` |
| `--once` | `false` | Run a single `watch` cycle and exit |
| `--force` | `false` | Overwrite existing `sentinel.config.json` on `init` |
| `--json` | `false` | Emit machine-readable JSON |

### Live Testnet Example

```bash
node packages/cli/dist/index.js forecast CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI --network testnet
```

Verified output against Stellar Testnet:

```text
Soroban TTL Sentinel — Contract Inspection
Contract: CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI  Network: testnet  Ledger: 6,019,269
WASM Hash: f9e4e118a1ce6e635dd9e3b640a97e50890d21707967a75f34f50ed9122fbe67
Overall Status: WARNING

Entry                         Kind         Live Until    Remaining       Est. Days   Bytes     Status
--------------------------------------------------------------------------------------------------
Contract Instance             instance     6139847       120,578         6.98d       292       WARNING
WASM Bytecode (f9e4e118...)   wasm         6139846       120,577         6.98d       20432     WARNING

State-Rent Cost Forecast (20,724 bytes tracked)
----------------------------------------------------------------
   30 days (  518,400 ledgers):  0.499474 XLM (4994745 stroops)
   90 days (1,555,200 ledgers):  1.498423 XLM (14984235 stroops)
  180 days (3,110,400 ledgers):  2.996847 XLM (29968469 stroops)
  365 days (6,307,200 ledgers):  6.076939 XLM (60769393 stroops)
```

---

## Core SDK Reference (`@soroban-sentinel/core`)

Source: [`packages/core/src/`](packages/core/src) — works in both **Node.js** and **browser** environments.

### 1. `SorobanTtlInspector` & Health Thresholds

Default ledger rate: `LEDGERS_PER_DAY = 17_280` (~5 seconds per ledger), `LEDGERS_PER_HOUR = 720`.

| Status | Default Condition | Meaning |
|---|---|---|
| `healthy` | `remainingLedgers > 120,960` | > ~7 days remaining |
| `warning` | `34,560 < remainingLedgers <= 120,960` | ~2–7 days remaining |
| `critical` | `0 < remainingLedgers <= 34,560` | <= ~2 days remaining |
| `archived` | `liveUntilLedger === null` or `<= 0` | Expired / archived from hot ledger |

```ts
import {
  SorobanTtlInspector,
  buildInstanceLedgerKey,
  buildStorageLedgerKey,
} from "@soroban-sentinel/core";

const inspector = new SorobanTtlInspector("mainnet");
const report = await inspector.inspectContract("C...", [
  { label: "Protocol Config", durability: "persistent", type: "symbol", value: "Config" },
  { label: "Epoch 42", durability: "persistent", type: "u64", value: "42" },
]);

console.log(report.overallStatus, report.entries);
```

### 2. State-Rent Forecaster (`rent-calculator.ts`)

`forecastEntryRent(sizeBytes, extendLedgers, kind, params)` computes Soroban state rent using:

```text
stroops = ceil(sizeBytes * extendLedgers * writeFeePerKbStroops / (1024 * rateDenominator))
```

Default `DEFAULT_RENT_PARAMS`:
- `writeFeePerKbStroops`: `1,950`
- `persistentRateDenominator`: `4,096` (used for `instance`, `wasm`, `persistent`)
- `temporaryRateDenominator`: `65,536` (used for `temporary` — 16× cheaper than persistent)

Use `fetchNetworkRentParams(server)` to query live on-chain `ConfigSetting` entries (`configSettingStateArchival`, `configSettingContractLedgerCostV0`, and `configSettingLiveSorobanStateSizeWindow`) to interpolate the current state-rent rate with automatic fallback to `DEFAULT_RENT_PARAMS`.

```ts
import { fetchNetworkRentParams, forecastContractRent } from "@soroban-sentinel/core";

const rentParams = await fetchNetworkRentParams(inspector.server);
const forecast = forecastContractRent(report, [30, 90, 180, 365], rentParams);
console.log(forecast.totalBytes, forecast.horizons);
```

### 3. Automated Keeper (`SorobanTtlKeeper`)

Builds `Operation.extendFootprintTtl` (with `readOnly` footprint) or `Operation.restoreFootprint` (with `readWrite` footprint) transactions in configurable batches (`batchSize`, default `20`), prepares them via `rpc.Server.prepareTransaction`, enforces optional `maxFeeStroops` caps, and either returns the simulated fee + unsigned XDR (`dryRun: true`) or signs, submits, and polls `getTransaction` until ledger confirmation (`confirmed` / `failed` / `timeout`):

```ts
import { SorobanTtlKeeper } from "@soroban-sentinel/core";

const keeper = new SorobanTtlKeeper("testnet");
const sim = await keeper.extendEntries({
  ledgerKeysXdr: report.entries.map((e) => e.ledgerKeyXdr),
  extendToLedgers: 518_400, // ~30 days
  sourcePublicKey: "G...",
  dryRun: true,
});
console.log("Simulated fee (stroops):", sim.estimatedFeeStroops);
```

### 4. Multi-Channel Alerter (`AlertDispatcher`)

Formats payloads for **Slack** (Block Kit), **Discord** (color-coded Embeds), and **generic JSON webhooks**, with per-target cooldown deduplication (default `3,600,000 ms` = 1 hour, applied only on successful HTTP delivery), 10s request timeouts, `RESOLVED` recovery notifications when a contract returns to `healthy`, and `exportState()` / `importState()` for daemon restart persistence.

```ts
import { AlertDispatcher } from "@soroban-sentinel/core";

const dispatcher = new AlertDispatcher(3_600_000);
const results = await dispatcher.dispatch(report, [
  { type: "slack", url: "https://hooks.slack.com/services/..." },
  { type: "discord", url: "https://discord.com/api/webhooks/..." },
]);
```

---

## Configuration Reference (`sentinel.config.json`)

See [`sentinel.config.example.json`](sentinel.config.example.json):

```json
{
  "network": "testnet",
  "warningLedgers": 120960,
  "criticalLedgers": 34560,
  "cooldownMs": 3600000,
  "alertTargets": [
    {
      "type": "slack",
      "url": "https://hooks.slack.com/services/CHANGE/ME"
    }
  ],
  "keeper": {
    "enabled": false,
    "sourcePublicKey": "G...",
    "secretEnvVar": "SOROBAN_KEEPER_SECRET",
    "extendToLedgers": 518400,
    "maxFeeStroops": 10000000,
    "minBalanceXlm": 5
  },
  "contracts": [
    {
      "label": "PayRail Escrow Testnet",
      "contractId": "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
      "storageKeys": [
        {
          "label": "Protocol Config",
          "durability": "persistent",
          "type": "symbol",
          "value": "Config"
        }
      ],
      "autoExtend": false
    }
  ]
}
```

---

## Live Web Dashboard (`@soroban-sentinel/dashboard`)

Source: [`apps/dashboard/src/`](apps/dashboard/src)

- **Network Switcher & Auto-Refresh:** Toggle between Stellar **Testnet** and **Mainnet** with live latest-ledger tracking, custom RPC URL override, and optional 30s / 60s auto-refresh polling.
- **Live Contract Inspector:** Pre-loaded with Testnet contract `CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI`; inspect any `C...` contract and custom storage keys (`symbol`, `string`, `u32`, `u64`, `i128`, `bytes`, `address`, `vec`, `xdr`) directly from the browser.
- **TTL Health Table & In-Browser Tx Simulation:** Visualizes `liveUntilLedger`, remaining ledgers, estimated days progress bar, XDR byte size, health badge, a copyable `extend` CLI command, and an in-browser **Extend / Restore dry-run simulator** returning estimated fees and unsigned XDR.
- **XLM State-Rent Cards:** Displays 30 / 90 / 180 / 365-day XLM rent projections using live on-chain `ConfigSetting` parameters.
- **Interactive Config Generator:** Configure Slack/Discord/Webhook targets, warning/critical day thresholds, custom RPC, keeper `G...` source, `maxFeeStroops`, `autoExtend`, and `autoRestore`, then copy or download `sentinel.config.json`.

---

## Monorepo Structure

```text
soroban-ttl-sentinel/
├── .github/workflows/
│   └── ci.yml                       # Unit tests + Core, CLI & Dashboard builds
├── packages/
│   ├── core/
│   │   ├── src/
│   │   │   ├── rpc-utils.ts         # createRpcServer (allowHttp), withRpcRetry backoff
│   │   │   ├── rpc-inspector.ts     # SorobanTtlInspector, key discovery, XDR builders
│   │   │   ├── rent-calculator.ts   # forecastEntryRent & dynamic rent interpolation
│   │   │   ├── keeper.ts            # SorobanTtlKeeper (extendEntries / restoreEntries)
│   │   │   ├── alerter.ts           # AlertDispatcher (Slack, Discord, Webhook + cooldown)
│   │   │   ├── types.ts
│   │   │   └── __tests__/           # Vitest unit suites (25 tests)
│   │   └── package.json
│   └── cli/
│       ├── src/
│       │   ├── index.ts             # inspect, forecast, discover, extend, restore, watch, init
│       │   ├── cli-utils.ts         # strict flag & config validation
│       │   ├── metrics.ts           # Prometheus /metrics & /healthz HTTP server
│       │   └── format.ts            # ANSI table formatters
│       └── package.json
├── apps/
│   └── dashboard/
│       └── src/
│           ├── App.tsx
│           └── components/          # Header, ContractSearchBar, TtlEntryTable,
│                                    # RentForecastPanel, KeeperConfigGenerator
├── sentinel.config.example.json
├── package.json
├── pnpm-workspace.yaml
└── LICENSE                          # Apache-2.0
```

---

## Quickstart & Testing

### Prerequisites
- **Node.js** `v22+`
- **pnpm** `v12+`

### Install, Test & Build
```bash
pnpm install --config.dangerously-allow-all-builds=true
pnpm run test
pnpm run build
```

### Launch the Web Dashboard
```bash
pnpm run dev:dashboard
```

### Run the Watch Daemon
```bash
cp sentinel.config.example.json sentinel.config.json
export SOROBAN_KEEPER_SECRET="S..."   # only if keeper.enabled = true
node packages/cli/dist/index.js watch --config sentinel.config.json --interval 300
```

### Run with Docker
```bash
docker build -t soroban-ttl-sentinel .
docker run --rm \
  -v $(pwd)/sentinel.config.json:/app/sentinel.config.json:ro \
  -e SOROBAN_KEEPER_SECRET="S..." \
  soroban-ttl-sentinel watch --config /app/sentinel.config.json --interval 300
```

---

## Security Best Practices

1. **Use a Dedicated Keeper Account:** Fund a separate Stellar account with a minimal XLM balance solely for `ExtendFootprintTTL` / `RestoreFootprint` fees. Never use your protocol admin or treasury key for the keeper daemon.
2. **Never Hardcode Secret Keys:** Always reference secrets via `keeper.secretEnvVar` (e.g., `SOROBAN_KEEPER_SECRET`) and keep `sentinel.config.json` gitignored.
3. **Simulate First:** Run `soroban-sentinel extend ... --dry-run` before enabling `autoExtend: true` in production.

---

## Roadmap

1. **M1 — Core, CLI & Live Dashboard** *(Completed)*: Live RPC TTL inspection, XLM rent forecasting, Slack/Discord/webhook alerting, `ExtendFootprintTTL` / `RestoreFootprint` keeper, and web UI.
2. **M2 — Full-History Indexer & Automatic Key Discovery** *(Completed)*: Pluggable `StorageKeyIndexer` (`rpc` paginated, `horizon` full-history `result_meta_xdr`, `mercury` GraphQL, and generic `http` indexers) with `watch` daemon caching and automatic key merging.
3. **M3 — Production Observability**: Prometheus `/metrics` exporter, Docker image, and multi-protocol hosted monitoring.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, test/build verification, and PR guidelines, and review our [Code of Conduct](CODE_OF_CONDUCT.md).

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
