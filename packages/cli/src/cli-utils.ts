import {
  buildStorageLedgerKey,
  buildWasmLedgerKey,
  isValidContractId,
  isValidPublicKey,
  type NetworkPreset,
  type SentinelConfig,
} from "@soroban-sentinel/core";

const BOOLEAN_FLAGS = new Set(["dry-run", "once", "json", "help", "h", "force"]);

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

export function parseNetworkFlag(raw: string | boolean | undefined): NetworkPreset {
  if (raw === undefined) return "testnet";
  if (raw === "testnet" || raw === "mainnet") return raw;
  throw new Error(
    `Invalid --network "${String(raw)}": expected "testnet" or "mainnet"`
  );
}

export function parsePositiveIntFlag(
  name: string,
  raw: string | boolean | undefined,
  defaultVal: number
): number {
  if (raw === undefined) return defaultVal;
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`Invalid --${name}: expected a positive integer`);
  }
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(
      `Invalid --${name} "${raw}": expected a positive integer`
    );
  }
  return n;
}

export function parseHorizonsFlag(raw: string | boolean | undefined): number[] {
  if (raw === undefined) return [30, 90, 180, 365];
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("Invalid --horizons: expected comma-separated positive integers");
  }
  const values = raw.split(",").map((part) => {
    const n = Number(part.trim());
    if (!Number.isInteger(n) || n <= 0) {
      throw new Error(
        `Invalid --horizons value "${part.trim()}": expected positive integers`
      );
    }
    return n;
  });
  return values;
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

  if (cfg.rpcUrl !== undefined) {
    if (typeof cfg.rpcUrl !== "string" || !cfg.rpcUrl.trim()) {
      throw new Error("config.rpcUrl must be a non-empty URL string");
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cfg.rpcUrl);
    } catch {
      throw new Error(`Invalid config.rpcUrl "${cfg.rpcUrl}"`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(
        `Invalid config.rpcUrl protocol "${parsedUrl.protocol}": expected http: or https:`
      );
    }
  }

  if (
    typeof cfg.warningLedgers !== "number" ||
    !Number.isFinite(cfg.warningLedgers) ||
    typeof cfg.criticalLedgers !== "number" ||
    !Number.isFinite(cfg.criticalLedgers) ||
    cfg.criticalLedgers <= 0 ||
    cfg.warningLedgers <= cfg.criticalLedgers
  ) {
    throw new Error("Config requires warningLedgers > criticalLedgers > 0");
  }

  if (
    cfg.cooldownMs !== undefined &&
    (typeof cfg.cooldownMs !== "number" ||
      !Number.isFinite(cfg.cooldownMs) ||
      cfg.cooldownMs < 0)
  ) {
    throw new Error("config.cooldownMs must be a non-negative number");
  }

  if (
    cfg.metricsPort !== undefined &&
    (typeof cfg.metricsPort !== "number" ||
      !Number.isInteger(cfg.metricsPort) ||
      cfg.metricsPort < 1 ||
      cfg.metricsPort > 65535)
  ) {
    throw new Error("config.metricsPort must be an integer between 1 and 65535");
  }

  if (!Array.isArray(cfg.contracts) || cfg.contracts.length === 0) {
    throw new Error("Config requires a non-empty contracts array");
  }

  for (const contract of cfg.contracts) {
    if (
      !contract ||
      typeof contract.contractId !== "string" ||
      !isValidContractId(contract.contractId)
    ) {
      throw new Error(
        `Invalid contractId "${String(contract?.contractId)}": expected a valid C... Soroban contract address`
      );
    }

    if (contract.wasmHash !== undefined) {
      if (typeof contract.wasmHash !== "string") {
        throw new Error(`Invalid wasmHash for ${contract.contractId}`);
      }
      buildWasmLedgerKey(contract.wasmHash);
    }

    if (contract.storageKeys !== undefined) {
      if (!Array.isArray(contract.storageKeys)) {
        throw new Error(`storageKeys must be an array for ${contract.contractId}`);
      }
      for (const spec of contract.storageKeys) {
        buildStorageLedgerKey(contract.contractId, spec);
      }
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
      !isValidPublicKey(cfg.keeper.sourcePublicKey)
    ) {
      throw new Error(
        "keeper.enabled requires a valid G... Ed25519 keeper.sourcePublicKey"
      );
    }
    if (
      typeof cfg.keeper.extendToLedgers !== "number" ||
      !Number.isFinite(cfg.keeper.extendToLedgers) ||
      cfg.keeper.extendToLedgers <= 0
    ) {
      throw new Error("keeper.extendToLedgers must be a positive number");
    }
    if (
      cfg.keeper.maxFeeStroops !== undefined &&
      (typeof cfg.keeper.maxFeeStroops !== "number" ||
        !Number.isFinite(cfg.keeper.maxFeeStroops) ||
        cfg.keeper.maxFeeStroops <= 0)
    ) {
      throw new Error("keeper.maxFeeStroops must be a positive number");
    }
    if (
      cfg.keeper.minBalanceXlm !== undefined &&
      (typeof cfg.keeper.minBalanceXlm !== "number" ||
        !Number.isFinite(cfg.keeper.minBalanceXlm) ||
        cfg.keeper.minBalanceXlm < 0)
    ) {
      throw new Error("keeper.minBalanceXlm must be a non-negative number");
    }
  }

  return cfg as SentinelConfig;
}
