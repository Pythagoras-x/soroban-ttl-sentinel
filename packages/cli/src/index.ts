#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";

net.setDefaultAutoSelectFamily(false);
import {
  AlertDispatcher,
  DEFAULT_THRESHOLDS,
  SorobanTtlInspector,
  SorobanTtlKeeper,
  createIndexer,
  fetchNetworkRentParams,
  forecastContractRent,
  getAccountBalanceStroops,
  mergeStorageKeys,
  parseStorageKeySpecs,
  type ContractInspectionReport,
  type IndexerConfig,
  type NetworkPreset,
  type SentinelConfig,
  type StorageKeySpec,
} from "@soroban-sentinel/core";
import {
  parseFlags,
  parseHorizonsFlag,
  parseIndexerProviderFlag,
  parseNetworkFlag,
  parsePositiveIntFlag,
  validateConfig,
} from "./cli-utils.js";
import { formatInspectionReport, formatRentForecast } from "./format.js";
import { startMetricsServer, type MetricsServerHandle } from "./metrics.js";

function printHelp(): void {
  console.log(`
soroban-sentinel — Soroban State-Archival TTL Monitor, Rent Forecaster & Keeper

Commands:
  inspect <contractId>   Inspect live TTL of Instance, WASM, and storage keys
  forecast <contractId>  Estimate 30/90/180/365-day XLM state-rent costs
  discover <contractId>  Discover active storage keys from recent RPC transactions
  extend <contractId>    Build/submit ExtendFootprintTTL transaction
  restore <contractId>   Build/submit RestoreFootprint transaction for archived entries
  watch                  Run sentinel monitor + webhook alerts + optional auto-keeper
  init                   Write a starter sentinel.config.json in the current directory

Options:
  --network <testnet|mainnet>     Stellar network (default: testnet)
  --network-passphrase <phrase>   Custom Stellar network passphrase
  --rpc <url>                     Custom Soroban RPC URL
  --keys <spec,...>               Custom keys (e.g. persistent:symbol:Config)
  --auto-discover                 Auto-discover storage keys via indexer and merge with --keys
  --indexer <provider>            Indexer provider: rpc (default), horizon, mercury, http
  --indexer-url <url>             Indexer endpoint URL (required for mercury/http)
  --account <G...>                Optional Stellar account to scope Horizon history
  --max-pages <n>                 Max pagination pages for key discovery (default: 10)
  --max-keys <n>                  Max unique keys to discover per contract (default: 1000)
  --wasm-hash <hex>               Known WASM hash (fallback if instance is archived)
  --horizons <30,90,180,365>      Forecast horizons in days
  --extend-to <ledgers>           Target TTL extension in ledgers (default: 518400)
  --max-fee <stroops>             Maximum fee per batch transaction in stroops
  --source <G...>                 Source public key for extend/restore transaction
  --secret <S...>                 Secret key (or set SOROBAN_KEEPER_SECRET env var)
  --dry-run                       Simulate without submitting
  --config <path>                 Config path for watch (default: sentinel.config.json)
  --interval <seconds>            Poll interval for watch (default: 300)
  --metrics-port <port>           Expose Prometheus /metrics and /healthz HTTP server
  --once                          Run a single watch cycle and exit
  --force                         Overwrite existing sentinel.config.json on init
  --json                          Output machine-readable JSON
`);
}

async function resolveCliKeys(params: {
  contractId: string;
  manualKeys: StorageKeySpec[];
  flags: Record<string, string | boolean>;
  network: NetworkPreset;
  rpcUrl?: string;
}): Promise<StorageKeySpec[]> {
  if (!params.flags["auto-discover"]) {
    return params.manualKeys;
  }
  const provider = parseIndexerProviderFlag(params.flags.indexer);
  const indexerUrl =
    typeof params.flags["indexer-url"] === "string"
      ? params.flags["indexer-url"]
      : undefined;
  const maxPages =
    params.flags["max-pages"] !== undefined
      ? parsePositiveIntFlag("max-pages", params.flags["max-pages"], 10)
      : 10;
  const maxKeys =
    params.flags["max-keys"] !== undefined
      ? parsePositiveIntFlag("max-keys", params.flags["max-keys"], 1000)
      : 1000;
  const startLedger =
    params.flags["start-ledger"] !== undefined
      ? parsePositiveIntFlag("start-ledger", params.flags["start-ledger"], 1)
      : undefined;
  const accountId =
    typeof params.flags.account === "string" ? params.flags.account : undefined;

  const indexer = createIndexer(
    {
      provider,
      url: indexerUrl,
      accountId,
      maxPages,
      maxKeys,
      startLedger,
    },
    {
      network: params.network,
      rpcUrl: params.rpcUrl,
      resolveEnv: (name) => process.env[name],
    }
  );
  const discovered = await indexer.discoverKeys(params.contractId);
  return mergeStorageKeys(params.contractId, params.manualKeys, discovered.keys);
}

async function run(): Promise<void> {
  const [, , command, ...rest] = process.argv;
  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  const { positional, flags } = parseFlags(rest);
  const network = parseNetworkFlag(flags.network);
  const networkPassphrase =
    typeof flags["network-passphrase"] === "string"
      ? flags["network-passphrase"]
      : undefined;
  const rpcUrl = typeof flags.rpc === "string" ? flags.rpc : undefined;
  const asJson = Boolean(flags.json);

  const keysFlag = typeof flags.keys === "string" ? flags.keys : "";
  const knownWasmHash =
    typeof flags["wasm-hash"] === "string" ? flags["wasm-hash"] : undefined;

  if (command === "inspect") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const keys = await resolveCliKeys({
      contractId,
      manualKeys: parseStorageKeySpecs(keysFlag),
      flags,
      network,
      rpcUrl,
    });
    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const report = await inspector.inspectContract(
      contractId,
      keys,
      DEFAULT_THRESHOLDS,
      { knownWasmHash }
    );

    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatInspectionReport(report));
    }
    return;
  }

  if (command === "forecast") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const keys = await resolveCliKeys({
      contractId,
      manualKeys: parseStorageKeySpecs(keysFlag),
      flags,
      network,
      rpcUrl,
    });
    const horizons = parseHorizonsFlag(flags.horizons);

    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const [report, rentParams] = await Promise.all([
      inspector.inspectContract(contractId, keys, DEFAULT_THRESHOLDS, {
        knownWasmHash,
      }),
      fetchNetworkRentParams(inspector.server),
    ]);
    const forecast = forecastContractRent(report, horizons, rentParams);

    if (asJson) {
      console.log(
        JSON.stringify(
          forecast,
          (_k, v) => (typeof v === "bigint" ? v.toString() : v),
          2
        )
      );
    } else {
      console.log(formatInspectionReport(report));
      console.log(formatRentForecast(forecast));
    }
    return;
  }

  if (command === "discover") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const provider = parseIndexerProviderFlag(flags.indexer);
    const indexerUrl =
      typeof flags["indexer-url"] === "string"
        ? flags["indexer-url"]
        : undefined;
    const limit = parsePositiveIntFlag("limit", flags.limit, 100);
    const maxPages = parsePositiveIntFlag("max-pages", flags["max-pages"], 10);
    const maxKeys = parsePositiveIntFlag("max-keys", flags["max-keys"], 1000);
    const startLedger =
      flags["start-ledger"] !== undefined
        ? parsePositiveIntFlag("start-ledger", flags["start-ledger"], 1)
        : undefined;
    const accountId =
      typeof flags.account === "string" ? flags.account : undefined;

    const indexer = createIndexer(
      {
        provider,
        url: indexerUrl,
        accountId,
        maxPages,
        maxKeys,
        startLedger,
      },
      {
        network,
        rpcUrl,
        resolveEnv: (name) => process.env[name],
      }
    );
    const result = await indexer.discoverKeys(contractId, {
      startLedger,
      limit,
      maxPages,
      maxKeys,
    });

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.keys.length === 0) {
      console.log(
        `No contract storage keys discovered via ${result.provider} (${result.pagesScanned} page(s) scanned).`
      );
    } else {
      console.log(
        `Discovered ${result.keys.length} storage key(s) via ${result.provider} (${result.pagesScanned} page(s)${result.truncated ? ", truncated" : ""}):`
      );
      for (const k of result.keys) {
        console.log(`  ${k.durability}:${k.type}:${k.value}`);
      }
    }
    return;
  }

  if (command === "extend" || command === "restore") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const sourcePublicKey =
      typeof flags.source === "string" ? flags.source : "";
    if (!sourcePublicKey) {
      throw new Error("Missing --source <G...> public key");
    }
    const maxFeeStroops =
      flags["max-fee"] !== undefined
        ? parsePositiveIntFlag("max-fee", flags["max-fee"], 1)
        : undefined;
    const keys = await resolveCliKeys({
      contractId,
      manualKeys: parseStorageKeySpecs(keysFlag),
      flags,
      network,
      rpcUrl,
    });

    const isDryRunFlag = Boolean(flags["dry-run"]);
    const secretKey = isDryRunFlag
      ? undefined
      : typeof flags.secret === "string"
        ? flags.secret
        : process.env.SOROBAN_KEEPER_SECRET;

    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const report = await inspector.inspectContract(
      contractId,
      keys,
      DEFAULT_THRESHOLDS,
      { knownWasmHash }
    );

    const keeper = new SorobanTtlKeeper(network, rpcUrl, {
      networkPassphrase,
    });

    const result =
      command === "extend"
        ? await keeper.extendEntries({
            ledgerKeysXdr: report.entries
              .filter((e) => e.status !== "archived")
              .map((e) => e.ledgerKeyXdr),
            extendToLedgers: parsePositiveIntFlag(
              "extend-to",
              flags["extend-to"],
              518_400
            ),
            sourcePublicKey,
            secretKey,
            dryRun: isDryRunFlag || !secretKey,
            maxFeeStroops,
          })
        : await keeper.restoreEntries({
            ledgerKeysXdr: report.entries
              .filter((e) => e.status === "archived" && e.kind !== "temporary")
              .map((e) => e.ledgerKeyXdr),
            sourcePublicKey,
            secretKey,
            dryRun: isDryRunFlag || !secretKey,
            maxFeeStroops,
            skipInvalidKeys: true,
          });

    console.log(JSON.stringify(result, null, 2));
    if (result.status === "failed" || result.status === "timeout") {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "init") {
    const targetPath = "sentinel.config.json";
    if (existsSync(targetPath) && !flags.force) {
      throw new Error(
        `${targetPath} already exists. Pass --force to overwrite.`
      );
    }
    const template: SentinelConfig = {
      network: "testnet",
      warningLedgers: DEFAULT_THRESHOLDS.warningLedgers,
      criticalLedgers: DEFAULT_THRESHOLDS.criticalLedgers,
      cooldownMs: 3_600_000,
      alertTargets: [
        { type: "slack", url: "https://hooks.slack.com/services/CHANGE/ME" },
      ],
      keeper: {
        enabled: false,
        sourcePublicKey: "G...",
        secretEnvVar: "SOROBAN_KEEPER_SECRET",
        extendToLedgers: 518_400,
        maxFeeStroops: 10_000_000,
        minBalanceXlm: 5,
      },
      contracts: [
        {
          label: "PayRail Escrow Testnet",
          contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
          storageKeys: [],
          autoExtend: false,
          autoRestore: false,
        },
      ],
    };
    writeFileSync(targetPath, `${JSON.stringify(template, null, 2)}\n`);
    console.log(`Wrote ${targetPath}`);
    return;
  }

  if (command === "watch") {
    const configPath =
      typeof flags.config === "string" ? flags.config : "sentinel.config.json";
    const config = validateConfig(JSON.parse(readFileSync(configPath, "utf8")));
    const watchDryRun = Boolean(flags["dry-run"]);

    const secretEnvName = config.keeper?.secretEnvVar ?? "SOROBAN_KEEPER_SECRET";
    const keeperSecret = process.env[secretEnvName];
    if (config.keeper?.enabled && !watchDryRun && !keeperSecret) {
      throw new Error(
        `keeper.enabled is true, but environment variable "${secretEnvName}" is not set. Set ${secretEnvName} or pass --dry-run.`
      );
    }

    const inspector = new SorobanTtlInspector(config.network, config.rpcUrl);
    const keeper = new SorobanTtlKeeper(config.network, config.rpcUrl, {
      networkPassphrase: config.networkPassphrase ?? networkPassphrase,
    });
    const dispatcher = new AlertDispatcher(config.cooldownMs);

    const discoveryCache = new Map<
      string,
      { fetchedAt: number; keys: StorageKeySpec[] }
    >();

    const stateFilePath =
      config.stateFile ?? process.env.SENTINEL_STATE_FILE ?? ".sentinel-state.json";
    if (existsSync(stateFilePath)) {
      try {
        const saved = JSON.parse(readFileSync(stateFilePath, "utf8")) as {
          alerts?: Record<string, unknown>;
          discoveryCache?: Record<
            string,
            { fetchedAt: number; keys: StorageKeySpec[] }
          >;
          lastSent?: Record<string, number>;
          activeAlerts?: string[];
        };
        dispatcher.importState(saved.alerts ?? saved);
        for (const [cid, entry] of Object.entries(saved.discoveryCache ?? {})) {
          if (
            entry &&
            typeof entry.fetchedAt === "number" &&
            Array.isArray(entry.keys)
          ) {
            discoveryCache.set(cid, entry);
          }
        }
      } catch (err) {
        console.warn(
          `Warning: failed to load sentinel state from ${stateFilePath}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    const metricsPort =
      flags["metrics-port"] !== undefined
        ? parsePositiveIntFlag("metrics-port", flags["metrics-port"], 9090)
        : config.metricsPort;
    let metricsServer: MetricsServerHandle | null = null;
    if (metricsPort !== undefined) {
      metricsServer = await startMetricsServer(metricsPort);
      console.log(`Metrics & health server listening on :${metricsServer.port}`);
    }

    const keeperRuns: Record<string, number> = {};
    const recordKeeperRun = (action: string, status: string) => {
      const k = `${action}:${status}`;
      keeperRuns[k] = (keeperRuns[k] ?? 0) + 1;
    };

    const resolveTargetStorageKeys = async (
      target: SentinelConfig["contracts"][number]
    ): Promise<StorageKeySpec[]> => {
      const manual = target.storageKeys ?? [];
      if (!target.autoDiscover) return manual;

      const idxConfig: IndexerConfig =
        typeof target.autoDiscover === "object"
          ? target.autoDiscover
          : config.indexer ?? { provider: "rpc" };

      const cacheTtlMs = idxConfig.cacheTtlMs ?? 900_000;
      const cached = discoveryCache.get(target.contractId);
      if (cached && Date.now() - cached.fetchedAt < cacheTtlMs) {
        return mergeStorageKeys(target.contractId, manual, cached.keys);
      }

      try {
        const indexer = createIndexer(idxConfig, {
          network: config.network,
          rpcUrl: config.rpcUrl,
          resolveEnv: (name) => process.env[name],
        });
        const discovered = await indexer.discoverKeys(target.contractId);
        discoveryCache.set(target.contractId, {
          fetchedAt: Date.now(),
          keys: discovered.keys,
        });
        console.log(
          `Indexer (${discovered.provider}) discovered ${discovered.keys.length} key(s) for ${target.contractId}`
        );
        return mergeStorageKeys(target.contractId, manual, discovered.keys);
      } catch (err) {
        console.warn(
          `Warning: key discovery failed for ${target.contractId}:`,
          err instanceof Error ? err.message : String(err)
        );
        return cached
          ? mergeStorageKeys(target.contractId, manual, cached.keys)
          : manual;
      }
    };

    let activeCycle: Promise<void> | null = null;

    const runCycle = async () => {
      if (activeCycle) {
        console.warn("Previous watch cycle still running; skipping tick.");
        return;
      }

      const execute = async () => {
        const reports: ContractInspectionReport[] = [];
        let cycleSuccess = true;
        let keeperBalanceXlm: number | null = null;

        if (config.keeper?.enabled && config.keeper.sourcePublicKey) {
          try {
            const stroops = await getAccountBalanceStroops(
              inspector.server,
              config.keeper.sourcePublicKey
            );
            if (stroops !== null) {
              keeperBalanceXlm = Number(stroops) / 10_000_000;
              const minBal = config.keeper.minBalanceXlm ?? 5;
              if (keeperBalanceXlm < minBal) {
                console.warn(
                  `Warning: keeper balance ${keeperBalanceXlm.toFixed(2)} XLM is below threshold ${minBal} XLM`
                );
                await dispatcher.dispatchOperationalAlert(
                  {
                    severity: "critical",
                    title: "Keeper Low XLM Balance",
                    message: `Keeper account ${config.keeper.sourcePublicKey} has ${keeperBalanceXlm.toFixed(2)} XLM (minimum: ${minBal} XLM).`,
                    network: config.network,
                    timestamp: new Date().toISOString(),
                  },
                  config.alertTargets
                );
              }
            }
          } catch (err) {
            console.warn(
              "Warning: failed to check keeper XLM balance:",
              err instanceof Error ? err.message : String(err)
            );
          }
        }

        for (const target of config.contracts) {
          try {
            const effectiveKeys = await resolveTargetStorageKeys(target);
            let report = await inspector.inspectContract(
              target.contractId,
              effectiveKeys,
              {
                warningLedgers: config.warningLedgers,
                criticalLedgers: config.criticalLedgers,
              },
              { knownWasmHash: target.wasmHash }
            );
            console.log(formatInspectionReport(report));

            let keeperMutated = false;

            if (config.keeper?.enabled && config.keeper.sourcePublicKey) {
              if (target.autoRestore) {
                const toRestore = report.entries
                  .filter(
                    (e) => e.status === "archived" && e.kind !== "temporary"
                  )
                  .map((e) => e.ledgerKeyXdr);
                if (toRestore.length > 0) {
                  try {
                    const res = await keeper.restoreEntries({
                      ledgerKeysXdr: toRestore,
                      sourcePublicKey: config.keeper.sourcePublicKey,
                      secretKey: watchDryRun ? undefined : keeperSecret,
                      dryRun: watchDryRun,
                      maxFeeStroops: config.keeper.maxFeeStroops,
                      skipInvalidKeys: true,
                    });
                    recordKeeperRun("restore", res.status);
                    console.log("Keeper (restore):", JSON.stringify(res));
                    if (res.status === "confirmed") {
                      keeperMutated = true;
                    } else if (
                      res.status === "failed" ||
                      res.status === "timeout"
                    ) {
                      cycleSuccess = false;
                      await dispatcher.dispatchOperationalAlert(
                        {
                          severity: "critical",
                          title: "Keeper Restore Failed",
                          message: res.error ?? `Restore ended with status ${res.status}`,
                          network: config.network,
                          contractId: target.contractId,
                          timestamp: new Date().toISOString(),
                        },
                        config.alertTargets
                      );
                    }
                  } catch (err) {
                    cycleSuccess = false;
                    recordKeeperRun("restore", "error");
                    const msg = err instanceof Error ? err.message : String(err);
                    console.error(`Keeper (restore) error for ${target.contractId}:`, msg);
                    await dispatcher.dispatchOperationalAlert(
                      {
                        severity: "critical",
                        title: "Keeper Restore Error",
                        message: msg,
                        network: config.network,
                        contractId: target.contractId,
                        timestamp: new Date().toISOString(),
                      },
                      config.alertTargets
                    );
                  }
                }
              }

              if (target.autoExtend) {
                const extendTemp = config.keeper.extendTemporary !== false;
                const batchSize = Math.max(1, config.keeper.batchSize ?? 20);
                const maxPerCycle =
                  config.keeper.maxBatchesPerCycle !== undefined
                    ? batchSize * config.keeper.maxBatchesPerCycle
                    : Infinity;

                const toExtend = report.entries
                  .filter(
                    (e) =>
                      (e.status === "warning" || e.status === "critical") &&
                      (extendTemp || e.kind !== "temporary")
                  )
                  .sort(
                    (a, b) =>
                      (a.remainingLedgers ?? Infinity) -
                      (b.remainingLedgers ?? Infinity)
                  )
                  .slice(0, maxPerCycle)
                  .map((e) => e.ledgerKeyXdr);
                if (toExtend.length > 0) {
                  try {
                    const res = await keeper.extendEntries({
                      ledgerKeysXdr: toExtend,
                      extendToLedgers:
                        target.extendToLedgers ?? config.keeper.extendToLedgers,
                      sourcePublicKey: config.keeper.sourcePublicKey,
                      secretKey: watchDryRun ? undefined : keeperSecret,
                      dryRun: watchDryRun,
                      maxFeeStroops: config.keeper.maxFeeStroops,
                      batchSize,
                    });
                    recordKeeperRun("extend", res.status);
                    console.log("Keeper (extend):", JSON.stringify(res));
                    if (res.status === "confirmed") {
                      keeperMutated = true;
                    } else if (
                      res.status === "failed" ||
                      res.status === "timeout"
                    ) {
                      cycleSuccess = false;
                      await dispatcher.dispatchOperationalAlert(
                        {
                          severity: "critical",
                          title: "Keeper Extend Failed",
                          message: res.error ?? `Extend ended with status ${res.status}`,
                          network: config.network,
                          contractId: target.contractId,
                          timestamp: new Date().toISOString(),
                        },
                        config.alertTargets
                      );
                    }
                  } catch (err) {
                    cycleSuccess = false;
                    recordKeeperRun("extend", "error");
                    const msg = err instanceof Error ? err.message : String(err);
                    console.error(`Keeper (extend) error for ${target.contractId}:`, msg);
                    await dispatcher.dispatchOperationalAlert(
                      {
                        severity: "critical",
                        title: "Keeper Extend Error",
                        message: msg,
                        network: config.network,
                        contractId: target.contractId,
                        timestamp: new Date().toISOString(),
                      },
                      config.alertTargets
                    );
                  }
                }
              }
            }

            if (keeperMutated) {
              report = await inspector.inspectContract(
                target.contractId,
                effectiveKeys,
                {
                  warningLedgers: config.warningLedgers,
                  criticalLedgers: config.criticalLedgers,
                },
                { knownWasmHash: target.wasmHash }
              );
            }

            reports.push(report);

            if (config.alertTargets.length > 0) {
              const deliveries = await dispatcher.dispatch(
                report,
                config.alertTargets
              );
              if (deliveries.length > 0) {
                console.log("Alerts:", JSON.stringify(deliveries));
              }
            }
          } catch (err) {
            cycleSuccess = false;
            console.error(
              `Contract ${target.contractId} cycle error:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }

        metricsServer?.update({
          lastCycleTimestampMs: Date.now(),
          lastCycleSuccess: cycleSuccess,
          keeperBalanceXlm,
          keeperRuns: { ...keeperRuns },
          reports,
        });

        try {
          writeFileSync(
            stateFilePath,
            `${JSON.stringify(
              {
                alerts: dispatcher.exportState(),
                discoveryCache: Object.fromEntries(discoveryCache.entries()),
              },
              null,
              2
            )}\n`
          );
        } catch (err) {
          console.warn(
            `Warning: failed to persist sentinel state to ${stateFilePath}:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      };

      activeCycle = execute().finally(() => {
        activeCycle = null;
      });
      await activeCycle;
    };

    await runCycle();
    if (flags.once) {
      await metricsServer?.close();
      return;
    }

    const intervalSec = parsePositiveIntFlag("interval", flags.interval, 300);
    const timer = setInterval(() => {
      runCycle().catch((err) => console.error("Watch cycle error:", err));
    }, intervalSec * 1000);

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`Received ${signal}; shutting down watch daemon.`);
      clearInterval(timer);
      if (activeCycle) {
        await activeCycle.catch(() => undefined);
      }
      await metricsServer?.close();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

run().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
