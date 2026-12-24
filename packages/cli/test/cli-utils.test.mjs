import test from "node:test";
import assert from "node:assert/strict";
import {
  parseFlags,
  parseHorizonsFlag,
  parseIndexerProviderFlag,
  parseNetworkFlag,
  parsePositiveIntFlag,
  validateConfig,
} from "../dist/cli-utils.js";
import { renderPrometheusMetrics } from "../dist/metrics.js";

const VALID_CONTRACT =
  "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI";
const VALID_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

test("parseFlags handles boolean flags before positional args and --key=value", () => {
  const res = parseFlags([
    "--dry-run",
    "--force",
    VALID_CONTRACT,
    "--network=mainnet",
    "--extend-to",
    "100000",
  ]);
  assert.deepEqual(res.positional, [VALID_CONTRACT]);
  assert.equal(res.flags["dry-run"], true);
  assert.equal(res.flags.force, true);
  assert.equal(res.flags.network, "mainnet");
  assert.equal(res.flags["extend-to"], "100000");
});

test("strict flag parsers reject invalid network, non-positive ints, and bad horizons", () => {
  assert.equal(parseNetworkFlag(undefined), "testnet");
  assert.equal(parseNetworkFlag("mainnet"), "mainnet");
  assert.throws(() => parseNetworkFlag("miannet"), /Invalid --network/);

  assert.equal(parsePositiveIntFlag("interval", undefined, 300), 300);
  assert.equal(parsePositiveIntFlag("interval", "60", 300), 60);
  assert.throws(() => parsePositiveIntFlag("interval", "abc", 300), /positive integer/);
  assert.throws(() => parsePositiveIntFlag("interval", "0", 300), /positive integer/);

  assert.deepEqual(parseHorizonsFlag("30, 90"), [30, 90]);
  assert.throws(() => parseHorizonsFlag("30,-5"), /positive integers/);
});

test("validateConfig accepts valid config and rejects placeholders/invalid fields", () => {
  const valid = validateConfig({
    network: "testnet",
    rpcUrl: "http://localhost:8000/soroban/rpc",
    warningLedgers: 120960,
    criticalLedgers: 34560,
    metricsPort: 9090,
    alertTargets: [{ type: "slack", url: "https://hooks.slack.com/test" }],
    keeper: {
      enabled: true,
      sourcePublicKey: VALID_G,
      extendToLedgers: 518400,
      maxFeeStroops: 1000000,
      minBalanceXlm: 5,
    },
    contracts: [
      {
        contractId: VALID_CONTRACT,
        storageKeys: [
          { durability: "persistent", type: "symbol", value: "Config" },
        ],
      },
    ],
  });
  assert.equal(valid.network, "testnet");

  assert.throws(
    () =>
      validateConfig({
        network: "testnet",
        warningLedgers: 100,
        criticalLedgers: 200,
        alertTargets: [],
        contracts: [{ contractId: VALID_CONTRACT }],
      }),
    /warningLedgers > criticalLedgers/
  );

  // Rejects placeholder "G..."
  assert.throws(
    () =>
      validateConfig({
        network: "testnet",
        warningLedgers: 120960,
        criticalLedgers: 34560,
        alertTargets: [],
        keeper: {
          enabled: true,
          sourcePublicKey: "G...",
          extendToLedgers: 518400,
        },
        contracts: [{ contractId: VALID_CONTRACT }],
      }),
    /Ed25519/
  );

  // Rejects invalid contractId
  assert.throws(
    () =>
      validateConfig({
        network: "testnet",
        warningLedgers: 120960,
        criticalLedgers: 34560,
        alertTargets: [],
        contracts: [{ contractId: "C123" }],
      }),
    /Invalid contractId/
  );

  // Rejects invalid wasmHash
  assert.throws(
    () =>
      validateConfig({
        network: "testnet",
        warningLedgers: 120960,
        criticalLedgers: 34560,
        alertTargets: [],
        contracts: [{ contractId: VALID_CONTRACT, wasmHash: "not-hex" }],
      }),
    /Invalid/
  );
});

test("renderPrometheusMetrics formats metrics cleanly", () => {
  const out = renderPrometheusMetrics({
    lastCycleTimestampMs: 1_700_000_000_000,
    lastCycleSuccess: true,
    keeperBalanceXlm: 42.5,
    keeperRuns: { "extend:confirmed": 2 },
    reports: [
      {
        contractId: VALID_CONTRACT,
        network: "testnet",
        rpcUrl: "https://soroban-testnet.stellar.org",
        currentLedger: 100,
        wasmHash: null,
        overallStatus: "healthy",
        inspectedAt: "2026-12-07T00:00:00.000Z",
        entries: [
          {
            keyLabel: "Contract Instance",
            kind: "instance",
            contractId: VALID_CONTRACT,
            ledgerKeyXdr: "AAAA",
            liveUntilLedger: 200000,
            currentLedger: 100,
            remainingLedgers: 199900,
            estimatedHours: 277.6,
            estimatedDays: 11.57,
            sizeBytes: 256,
            status: "healthy",
          },
        ],
      },
    ],
  });
  assert.match(out, /soroban_sentinel_last_cycle_success 1/);
  assert.match(out, /soroban_sentinel_keeper_balance_xlm 42\.5000000/);
  assert.match(out, /soroban_sentinel_keeper_runs_total\{action="extend",status="confirmed"\} 2/);
  assert.match(out, /soroban_sentinel_contract_status\{contract=".*",network="testnet"\} 0/);
  assert.match(out, /soroban_sentinel_contract_entries_total\{.*,status="healthy"\} 1/);
  assert.match(out, /soroban_sentinel_contract_min_remaining_ledgers\{.*\} 199900/);
  assert.match(out, /soroban_sentinel_entry_remaining_ledgers\{.*\} 199900/);

  const capped = renderPrometheusMetrics(
    {
      lastCycleTimestampMs: 1_700_000_000_000,
      lastCycleSuccess: true,
      keeperBalanceXlm: null,
      keeperRuns: {},
      reports: [
        {
          contractId: VALID_CONTRACT,
          network: "testnet",
          rpcUrl: "https://soroban-testnet.stellar.org",
          currentLedger: 100,
          wasmHash: null,
          overallStatus: "healthy",
          inspectedAt: "2026-12-07T00:00:00.000Z",
          entries: [
            {
              keyLabel: "Entry 1",
              kind: "instance",
              contractId: VALID_CONTRACT,
              ledgerKeyXdr: "AAAA",
              liveUntilLedger: 200000,
              currentLedger: 100,
              remainingLedgers: 199900,
              estimatedHours: 277.6,
              estimatedDays: 11.57,
              sizeBytes: 256,
              status: "healthy",
            },
            {
              keyLabel: "Entry 2",
              kind: "persistent",
              contractId: VALID_CONTRACT,
              ledgerKeyXdr: "BBBB",
              liveUntilLedger: 150000,
              currentLedger: 100,
              remainingLedgers: 149900,
              estimatedHours: 208.2,
              estimatedDays: 8.67,
              sizeBytes: 128,
              status: "healthy",
            },
          ],
        },
      ],
    },
    { maxEntryMetricsPerContract: 1 }
  );
  assert.match(capped, /entry="Entry 1"/);
  assert.doesNotMatch(capped, /entry="Entry 2"/);
  assert.match(capped, /soroban_sentinel_contract_min_remaining_ledgers\{.*\} 149900/);
});

test("parseIndexerProviderFlag & validateConfig handle indexer and autoDiscover", () => {
  assert.equal(parseIndexerProviderFlag(undefined), "rpc");
  assert.equal(parseIndexerProviderFlag("horizon"), "horizon");
  assert.equal(parseIndexerProviderFlag("mercury"), "mercury");
  assert.equal(parseIndexerProviderFlag("http"), "http");
  assert.throws(() => parseIndexerProviderFlag("unknown"), /Invalid --indexer/);

  const parsed = parseFlags(["--auto-discover", VALID_CONTRACT, "--indexer=horizon"]);
  assert.equal(parsed.flags["auto-discover"], true);
  assert.equal(parsed.flags.indexer, "horizon");
  assert.deepEqual(parsed.positional, [VALID_CONTRACT]);

  const valid = validateConfig({
    network: "mainnet",
    warningLedgers: 120960,
    criticalLedgers: 34560,
    alertTargets: [],
    indexer: {
      provider: "horizon",
      accountId: VALID_G,
      maxPages: 15,
      maxKeys: 500,
      cacheTtlMs: 600000,
      durabilities: ["persistent"],
    },
    keeper: {
      enabled: true,
      sourcePublicKey: VALID_G,
      extendToLedgers: 518400,
      batchSize: 15,
      maxBatchesPerCycle: 5,
      extendTemporary: false,
    },
    contracts: [
      {
        contractId: VALID_CONTRACT,
        autoDiscover: true,
      },
    ],
  });
  assert.equal(valid.indexer?.provider, "horizon");
  assert.equal(valid.indexer?.accountId, VALID_G);
  assert.equal(valid.keeper?.batchSize, 15);

  assert.throws(
    () =>
      validateConfig({
        network: "mainnet",
        warningLedgers: 120960,
        criticalLedgers: 34560,
        alertTargets: [],
        indexer: { provider: "mercury" },
        contracts: [{ contractId: VALID_CONTRACT }],
      }),
    /url is required/
  );
});
