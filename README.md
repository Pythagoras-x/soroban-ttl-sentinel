# Soroban TTL Sentinel

**Soroban TTL Sentinel** (`soroban-ttl-sentinel`) is an operational reliability suite for Stellar's **Soroban** smart contract platform: live **State-Archival TTL monitoring**, **XLM state-rent forecasting**, **webhook/Slack/Discord alerting**, and an **automated `ExtendFootprintTTL` / `RestoreFootprint` keeper**.

---

## Why State-Archival Tooling Matters on Soroban

Unlike EVM chains where contract bytecode and storage live permanently, **Soroban enforces State Archival (TTL)**. Every Contract Instance, WASM Bytecode entry, Persistent key, and Temporary key has a `liveUntilLedgerSeq` expiration:

- If a contract's **WASM** or **Instance** expires, every user transaction targeting that contract fails until someone submits a `RestoreFootprint` transaction.
- Production DeFi, PayFi, and RWA protocols need automated visibility into remaining TTL, predictable XLM rent budgets, and proactive renewal before entries hit archival thresholds.

---

## Architecture

```mermaid
flowchart LR
    RPC["Soroban RPC (Testnet / Mainnet)"] -->|"getLatestLedger + getLedgerEntries"| Inspector["@soroban-sentinel/core Inspector"]
    Inspector --> Forecaster["XLM State-Rent Forecaster (30/90/180/365d)"]
    Inspector --> Alerter["AlertDispatcher (Slack / Discord / Webhook)"]
    Inspector --> Keeper["SorobanTtlKeeper (ExtendFootprintTTL / RestoreFootprint)"]
    Inspector --> CLI["@soroban-sentinel/cli (inspect / forecast / extend / watch)"]
    Inspector --> Web["@soroban-sentinel/dashboard (Live Web UI)"]
```

---

## Monorepo Structure

```text
soroban-ttl-sentinel/
├── packages/
│   ├── core/       # @soroban-sentinel/core — RPC inspector, rent forecaster, keeper, alerter
│   └── cli/        # @soroban-sentinel/cli — soroban-sentinel CLI & watch daemon
├── apps/
│   └── dashboard/  # @soroban-sentinel/dashboard — React + Vite + Tailwind live web UI
└── sentinel.config.example.json
```

---

## Quickstart

### 1. Install & Build
```bash
pnpm install --config.dangerously-allow-all-builds=true
pnpm run test
pnpm run build
```

### 2. Inspect & Forecast a Live Stellar Testnet Contract
```bash
node packages/cli/dist/index.js forecast CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI --network testnet
```

Sample live output:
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

### 3. Run the Watch Daemon & Auto-Keeper
```bash
cp sentinel.config.example.json sentinel.config.json
node packages/cli/dist/index.js watch --config sentinel.config.json --interval 300
```

### 4. Launch the Live Web Dashboard
```bash
pnpm run dev:dashboard
```

---

## SDK Usage

```ts
import {
  SorobanTtlInspector,
  forecastContractRent,
} from "@soroban-sentinel/core";

const inspector = new SorobanTtlInspector("mainnet");
const report = await inspector.inspectContract("C...", [
  { label: "Config", durability: "persistent", type: "symbol", value: "Config" },
]);
const forecast = forecastContractRent(report, [30, 90, 365]);
console.log(report.overallStatus, forecast.horizons);
```

---

## Roadmap

1. **M1 — Core, CLI & Dashboard** *(Current)*: Live RPC TTL inspection, XLM rent forecasting, Slack/Discord/webhook alerting, `ExtendFootprintTTL` / `RestoreFootprint` keeper, and web UI.
2. **M2 — Automatic Key Discovery**: Ledger-event & contract-invocation indexing to auto-discover active `Persistent` keys without manual key configuration.
3. **M3 — Multi-Protocol Hosted Monitor**: Prometheus `/metrics` exporter, Docker image, and hosted SaaS alerting for Stellar Mainnet protocols.
