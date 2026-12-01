#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import net from "node:net";

net.setDefaultAutoSelectFamily(false);
import {
  AlertDispatcher,
  DEFAULT_THRESHOLDS,
  SorobanTtlInspector,
  SorobanTtlKeeper,
  forecastContractRent,
  type NetworkPreset,
  type SentinelConfig,
  type StorageKeySpec,
} from "@soroban-sentinel/core";
import { formatInspectionReport, formatRentForecast } from "./format.js";

function parseFlags(args: string[]): {
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function parseKeysFlag(raw?: string | boolean): StorageKeySpec[] {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [durability, type, value] = part.split(":");
      if (!durability || !type || !value) {
        throw new Error(
          `Invalid --keys segment "${part}". Expected <persistent|temporary>:<symbol|string|u64|address>:<value>`
        );
      }
      return {
        durability: durability as StorageKeySpec["durability"],
        type: type as StorageKeySpec["type"],
        value,
      };
    });
}

function printHelp(): void {
  console.log(`
soroban-sentinel — Soroban State-Archival TTL Monitor, Rent Forecaster & Keeper

Commands:
  inspect <contractId>   Inspect live TTL of Instance, WASM, and storage keys
  forecast <contractId>  Estimate 30/90/180/365-day XLM state-rent costs
  extend <contractId>    Build/submit ExtendFootprintTTL transaction
  watch                  Run sentinel monitor + webhook alerts + optional auto-keeper
  init                   Write a starter sentinel.config.json in the current directory

Options:
  --network <testnet|mainnet>   Stellar network (default: testnet)
  --rpc <url>                   Custom Soroban RPC URL
  --keys <spec,...>             Custom keys (e.g. persistent:symbol:Config)
  --horizons <30,90,180,365>    Forecast horizons in days
  --extend-to <ledgers>         Target TTL extension in ledgers (default: 518400)
  --source <G...>               Source public key for extend transaction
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

  if (command === "inspect") {
    const contractId = positional[0];
    if (!contractId) throw new Error("Missing <contractId>");
    const keys = parseKeysFlag(flags.keys);
    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const report = await inspector.inspectContract(contractId, keys);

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
    const keys = parseKeysFlag(flags.keys);
    const horizons =
      typeof flags.horizons === "string"
        ? flags.horizons.split(",").map((n) => Number(n.trim()))
        : [30, 90, 180, 365];

    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const report = await inspector.inspectContract(contractId, keys);
    const forecast = forecastContractRent(report, horizons);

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
    const keys = parseKeysFlag(flags.keys);

    const inspector = new SorobanTtlInspector(network, rpcUrl);
    const report = await inspector.inspectContract(contractId, keys);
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
    const config = JSON.parse(readFileSync(configPath, "utf8")) as SentinelConfig;
    const inspector = new SorobanTtlInspector(config.network, config.rpcUrl);
    const keeper = new SorobanTtlKeeper(config.network, config.rpcUrl);
    const dispatcher = new AlertDispatcher(config.cooldownMs);

    const runCycle = async () => {
      for (const target of config.contracts) {
        const report = await inspector.inspectContract(
          target.contractId,
          target.storageKeys ?? [],
          {
            warningLedgers: config.warningLedgers,
            criticalLedgers: config.criticalLedgers,
          }
        );
        console.log(formatInspectionReport(report));

        if (report.overallStatus !== "healthy" && config.alertTargets.length > 0) {
          const deliveries = await dispatcher.dispatch(report, config.alertTargets);
          console.log("Alerts:", JSON.stringify(deliveries));
        }

        if (
          config.keeper?.enabled &&
          target.autoExtend &&
          config.keeper.sourcePublicKey
        ) {
          const toExtend = report.entries
            .filter((e) => e.status === "warning" || e.status === "critical")
            .map((e) => e.ledgerKeyXdr);
          if (toExtend.length > 0) {
            const secretKey = config.keeper.secretEnvVar
              ? process.env[config.keeper.secretEnvVar]
              : undefined;
            const res = await keeper.extendEntries({
              ledgerKeysXdr: toExtend,
              extendToLedgers:
                target.extendToLedgers ?? config.keeper.extendToLedgers,
              sourcePublicKey: config.keeper.sourcePublicKey,
              secretKey,
              dryRun: !secretKey,
            });
            console.log("Keeper:", JSON.stringify(res));
          }
        }
      }
    };

    await runCycle();
    if (flags.once) return;

    const intervalSec =
      typeof flags.interval === "string" ? Number(flags.interval) : 300;
    setInterval(() => {
      runCycle().catch((err) => console.error("Watch cycle error:", err));
    }, intervalSec * 1000);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

run().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
