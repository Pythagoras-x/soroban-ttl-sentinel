import type { SentinelConfig } from "@soroban-sentinel/core";

const BOOLEAN_FLAGS = new Set(["dry-run", "once", "json", "help", "h"]);

export function parseFlags(args: string[]): {
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        flags[key] = arg.slice(eqIdx + 1);
        continue;
      }

      const key = arg.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }

      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else if (arg === "-h") {
      flags.h = true;
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

export function validateConfig(raw: unknown): SentinelConfig {
  if (!raw || typeof raw !== "object") {
    throw new Error("Config must be a JSON object");
  }
  const cfg = raw as Partial<SentinelConfig>;

  if (cfg.network !== "testnet" && cfg.network !== "mainnet") {
    throw new Error(
      `Invalid config.network "${String(cfg.network)}": expected "testnet" or "mainnet"`
    );
  }

  if (
    typeof cfg.warningLedgers !== "number" ||
    typeof cfg.criticalLedgers !== "number" ||
    cfg.criticalLedgers <= 0 ||
    cfg.warningLedgers <= cfg.criticalLedgers
  ) {
    throw new Error(
      "Config requires warningLedgers > criticalLedgers > 0"
    );
  }

  if (!Array.isArray(cfg.contracts) || cfg.contracts.length === 0) {
    throw new Error("Config requires a non-empty contracts array");
  }

  for (const contract of cfg.contracts) {
    if (!contract || typeof contract.contractId !== "string" || !contract.contractId.trim()) {
      throw new Error("Each contract entry must specify a valid contractId");
    }
  }

  if (!Array.isArray(cfg.alertTargets)) {
    throw new Error("Config requires an alertTargets array");
  }

  for (const target of cfg.alertTargets) {
    if (
      !target ||
      (target.type !== "slack" &&
        target.type !== "discord" &&
        target.type !== "webhook") ||
      typeof target.url !== "string" ||
      !target.url.trim()
    ) {
      throw new Error(
        "Each alertTarget must have a valid type (slack|discord|webhook) and url"
      );
    }
  }

  if (cfg.keeper?.enabled) {
    if (
      typeof cfg.keeper.sourcePublicKey !== "string" ||
      !cfg.keeper.sourcePublicKey.startsWith("G")
    ) {
      throw new Error(
        "keeper.enabled requires a valid G... keeper.sourcePublicKey"
      );
    }
    if (
      typeof cfg.keeper.extendToLedgers !== "number" ||
      cfg.keeper.extendToLedgers <= 0
    ) {
      throw new Error("keeper.extendToLedgers must be a positive number");
    }
  }

  return cfg as SentinelConfig;
}
