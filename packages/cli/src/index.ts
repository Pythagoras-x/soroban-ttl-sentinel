#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";

net.setDefaultAutoSelectFamily(false);
import {
  AlertDispatcher,
  DEFAULT_THRESHOLDS,
  SorobanTtlInspector,
  SorobanTtlKeeper,
  fetchNetworkRentParams,
  forecastContractRent,
  parseStorageKeySpecs,
  type NetworkPreset,
  type SentinelConfig,
} from "@soroban-sentinel/core";
import { parseFlags, validateConfig } from "./cli-utils.js";
import { formatInspectionReport, formatRentForecast } from "./format.js";

function printHelp(): void {
  console.log(`
soroban-sentinel — Soroban State-Archival TTL Monitor, Rent Forecaster & Keeper

Commands:
  inspect <contractId>   Inspect live TTL of Instance, WASM, and storage keys
  forecast <contractId>  Estimate 30/90/180/365-day XLM state-rent costs
  extend <contractId>    Build/submit ExtendFootprintTTL transaction
  restore <contractId>   Build/submit RestoreFootprint transaction for archived entries
  watch                  Run sentinel monitor + webhook alerts + optional auto-keeper
  init                   Write a starter sentinel.config.json in the current directory

Options:
  --network <testnet|mainnet>   Stellar network (default: testnet)
  --rpc <url>                   Custom Soroban RPC URL
  --keys <spec,...>             Custom keys (e.g. persistent:symbol:Config)
  --wasm-hash <hex>             Known WASM hash (fallback if instance is archived)
  --horizons <30,90,180,365>    Forecast horizons in days
  --extend-to <ledgers>         Target TTL extension in ledgers (default: 518400)
  --max-fee <stroops>           Maximum fee per batch transaction in stroops
  --source <G...>               Source public key for extend/restore transaction
  --secret <S...>               Optional secret key to sign & submit
  --dry-run                     Simulate without submitting
  --config <path>               Config path for watch (default: sentinel.config.json)
  --interval <seconds>          Poll interval for watch (default: 300)
  --once                        Run a single watch cycle and exit
  --json                        Output machine-readable JSON
`);
}

async function run(): Promise<void> {
  const [, , command, ...rest] = process.argv;
  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  const { positional, flags } = parseFlags(rest);
  const network = (
    flags.network === "mainnet" ? "mainnet" : "testnet"
  ) as NetworkPreset;
  const rpcUrl = typeof flags.rpc === "string" ? flags.rpc : undefined;
  const asJson = Boolean(flags.json);

  const keysFlag = typeof flags.keys === "string" ? flags.keys : "";
  const knownWasmHash =
    typeof flags["wasm-hash"] === "string" ? flags["wasm-hash"] : undefined;

  if (command === "inspect") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const keys = parseStorageKeySpecs(keysFlag);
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
    const keys = parseStorageKeySpecs(keysFlag);
    const horizons =
      typeof flags.horizons === "string"
        ? flags.horizons.split(",").map((n) => Number(n.trim()))
        : [30, 90, 180, 365];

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

  if (command === "extend") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const sourcePublicKey =
      typeof flags.source === "string" ? flags.source : "";
    if (!sourcePublicKey) {
      throw new Error("Missing --source <G...> public key");
    }
    const extendToLedgers =
      typeof flags["extend-to"] === "string"
        ? Number(flags["extend-to"])
        : 518_400;
    const maxFeeStroops =
      typeof flags["max-fee"] === "string"
        ? Number(flags["max-fee"])
        : undefined;
    const keys = parseStorageKeySpecs(keysFlag);

    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const report = await inspector.inspectContract(
      contractId,
      keys,
      DEFAULT_THRESHOLDS,
      { knownWasmHash }
    );
    const ledgerKeysXdr = report.entries
      .filter((e) => e.status !== "archived")
      .map((e) => e.ledgerKeyXdr);

    const keeper = new SorobanTtlKeeper(network, rpcUrl);
    const result = await keeper.extendEntries({
      ledgerKeysXdr,
      extendToLedgers,
      sourcePublicKey,
      secretKey: typeof flags.secret === "string" ? flags.secret : undefined,
      dryRun: Boolean(flags["dry-run"]) || typeof flags.secret !== "string",
      maxFeeStroops,
    });

    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "restore") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const sourcePublicKey =
      typeof flags.source === "string" ? flags.source : "";
    if (!sourcePublicKey) {
      throw new Error("Missing --source <G...> public key");
    }
    const maxFeeStroops =
      typeof flags["max-fee"] === "string"
        ? Number(flags["max-fee"])
        : undefined;
    const keys = parseStorageKeySpecs(keysFlag);

    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const report = await inspector.inspectContract(
      contractId,
      keys,
      DEFAULT_THRESHOLDS,
      { knownWasmHash }
    );
    const ledgerKeysXdr = report.entries
      .filter((e) => e.status === "archived" && e.kind !== "temporary")
      .map((e) => e.ledgerKeyXdr);

    const keeper = new SorobanTtlKeeper(network, rpcUrl);
    const result = await keeper.restoreEntries({
      ledgerKeysXdr,
      sourcePublicKey,
      secretKey: typeof flags.secret === "string" ? flags.secret : undefined,
      dryRun: Boolean(flags["dry-run"]) || typeof flags.secret !== "string",
      maxFeeStroops,
    });

    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "init") {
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
      },
      contracts: [
        {
          label: "PayRail Escrow Testnet",
          contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
          storageKeys: [],
          autoExtend: false,
        },
      ],
    };
    writeFileSync("sentinel.config.json", `${JSON.stringify(template, null, 2)}\n`);
    console.log("Wrote sentinel.config.json");
    return;
  }

  if (command === "watch") {
    const configPath =
      typeof flags.config === "string" ? flags.config : "sentinel.config.json";
    const config = validateConfig(JSON.parse(readFileSync(configPath, "utf8")));
    const inspector = new SorobanTtlInspector(config.network, config.rpcUrl);
    const keeper = new SorobanTtlKeeper(config.network, config.rpcUrl);
    const dispatcher = new AlertDispatcher(config.cooldownMs);

    const stateFilePath = config.stateFile ?? ".sentinel-state.json";
    if (existsSync(stateFilePath)) {
      try {
        const saved = JSON.parse(readFileSync(stateFilePath, "utf8"));
        dispatcher.importState(saved);
      } catch (err) {
        console.warn(
          `Warning: failed to load alert state from ${stateFilePath}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    let isRunning = false;

    const runCycle = async () => {
      if (isRunning) {
        console.warn("Previous watch cycle still running; skipping tick.");
        return;
      }
      isRunning = true;
      try {
        for (const target of config.contracts) {
          try {
            const report = await inspector.inspectContract(
              target.contractId,
              target.storageKeys ?? [],
              {
                warningLedgers: config.warningLedgers,
                criticalLedgers: config.criticalLedgers,
              },
              { knownWasmHash: target.wasmHash }
            );
            console.log(formatInspectionReport(report));

            if (config.alertTargets.length > 0) {
              const deliveries = await dispatcher.dispatch(
                report,
                config.alertTargets
              );
              if (deliveries.length > 0) {
                console.log("Alerts:", JSON.stringify(deliveries));
              }
            }

            if (config.keeper?.enabled && config.keeper.sourcePublicKey) {
              const secretKey = config.keeper.secretEnvVar
                ? process.env[config.keeper.secretEnvVar]
                : undefined;

              if (target.autoExtend) {
                const toExtend = report.entries
                  .filter(
                    (e) => e.status === "warning" || e.status === "critical"
                  )
                  .map((e) => e.ledgerKeyXdr);
                if (toExtend.length > 0) {
                  const res = await keeper.extendEntries({
                    ledgerKeysXdr: toExtend,
                    extendToLedgers:
                      target.extendToLedgers ?? config.keeper.extendToLedgers,
                    sourcePublicKey: config.keeper.sourcePublicKey,
                    secretKey,
                    dryRun: !secretKey,
                    maxFeeStroops: config.keeper.maxFeeStroops,
                  });
                  console.log("Keeper (extend):", JSON.stringify(res));
                }
              }

              if (target.autoRestore) {
                const toRestore = report.entries
                  .filter(
                    (e) => e.status === "archived" && e.kind !== "temporary"
                  )
                  .map((e) => e.ledgerKeyXdr);
                if (toRestore.length > 0) {
                  const res = await keeper.restoreEntries({
                    ledgerKeysXdr: toRestore,
                    sourcePublicKey: config.keeper.sourcePublicKey,
                    secretKey,
                    dryRun: !secretKey,
                    maxFeeStroops: config.keeper.maxFeeStroops,
                  });
                  console.log("Keeper (restore):", JSON.stringify(res));
                }
              }
            }
          } catch (err) {
            console.error(
              `Contract ${target.contractId} cycle error:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }

        try {
          writeFileSync(
            stateFilePath,
            `${JSON.stringify(dispatcher.exportState(), null, 2)}\n`
          );
        } catch (err) {
          console.warn(
            `Warning: failed to persist alert state to ${stateFilePath}:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      } finally {
        isRunning = false;
      }
    };

    await runCycle();
    if (flags.once) return;

    const intervalSec =
      typeof flags.interval === "string" ? Number(flags.interval) : 300;
    const timer = setInterval(() => {
      runCycle().catch((err) => console.error("Watch cycle error:", err));
    }, intervalSec * 1000);

    const shutdown = (signal: string) => {
      console.log(`Received ${signal}; shutting down watch daemon.`);
      clearInterval(timer);
      process.exit(0);
    };
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

run().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
