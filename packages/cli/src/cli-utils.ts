import {
  buildStorageLedgerKey,
  buildWasmLedgerKey,
  isValidContractId,
  isValidPublicKey,
  type IndexerConfig,
  type IndexerProvider,
  type NetworkPreset,
  type SentinelConfig,
} from "@soroban-sentinel/core";

const BOOLEAN_FLAGS = new Set([
  "dry-run",
  "once",
  "json",
  "help",
  "h",
  "force",
  "auto-discover",
]);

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

const VALID_INDEXER_PROVIDERS = new Set<IndexerProvider>([
  "rpc",
  "horizon",
  "mercury",
  "http",
]);

export function parseIndexerProviderFlag(
  raw: string | boolean | undefined
): IndexerProvider {
  if (raw === undefined) return "rpc";
  if (
    typeof raw === "string" &&
    VALID_INDEXER_PROVIDERS.has(raw as IndexerProvider)
  ) {
    return raw as IndexerProvider;
  }
  throw new Error(
    `Invalid --indexer "${String(raw)}": expected "rpc", "horizon", "mercury", or "http"`
  );
}

function validateIndexerConfig(raw: unknown, label: string): void {
  if (!raw || typeof raw !== "object") {
    throw new Error(`${label} must be an object`);
  }
  const idx = raw as Partial<IndexerConfig>;
  if (!idx.provider || !VALID_INDEXER_PROVIDERS.has(idx.provider)) {
    throw new Error(
      `Invalid ${label}.provider "${String(idx.provider)}": expected rpc, horizon, mercury, or http`
    );
  }
  if ((idx.provider === "mercury" || idx.provider === "http") && !idx.url) {
    throw new Error(`${label}.url is required for provider "${idx.provider}"`);
  }
  if (idx.url !== undefined) {
    if (typeof idx.url !== "string" || !idx.url.trim()) {
      throw new Error(`${label}.url must be a non-empty URL string`);
    }
    let parsed: URL;
    try {
      parsed = new URL(idx.url);
    } catch {
      throw new Error(`Invalid ${label}.url "${idx.url}"`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(
        `Invalid ${label}.url protocol "${parsed.protocol}": expected http: or https:`
      );
    }
  }
  if (
    idx.maxPages !== undefined &&
    (typeof idx.maxPages !== "number" ||
      !Number.isInteger(idx.maxPages) ||
      idx.maxPages <= 0)
  ) {
    throw new Error(`${label}.maxPages must be a positive integer`);
  }
  if (
    idx.maxKeys !== undefined &&
    (typeof idx.maxKeys !== "number" ||
      !Number.isInteger(idx.maxKeys) ||
      idx.maxKeys <= 0)
  ) {
    throw new Error(`${label}.maxKeys must be a positive integer`);
  }
  if (
    idx.cacheTtlMs !== undefined &&
    (typeof idx.cacheTtlMs !== "number" ||
      !Number.isFinite(idx.cacheTtlMs) ||
      idx.cacheTtlMs < 0)
  ) {
    throw new Error(`${label}.cacheTtlMs must be a non-negative number`);
  }
  if (idx.durabilities !== undefined) {
    if (
      !Array.isArray(idx.durabilities) ||
      idx.durabilities.some((d) => d !== "persistent" && d !== "temporary")
    ) {
      throw new Error(
        `${label}.durabilities must be an array of "persistent" and/or "temporary"`
      );
    }
  }
  if (
    idx.accountId !== undefined &&
    (typeof idx.accountId !== "string" || !isValidPublicKey(idx.accountId))
  ) {
    throw new Error(
      `Invalid ${label}.accountId "${String(idx.accountId)}": expected a valid G... Stellar public key`
    );
  }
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

    if (
      contract.autoDiscover !== undefined &&
      typeof contract.autoDiscover !== "boolean"
    ) {
      validateIndexerConfig(
        contract.autoDiscover,
        `contracts[${contract.contractId}].autoDiscover`
      );
    }
  }

  if (cfg.indexer !== undefined) {
    validateIndexerConfig(cfg.indexer, "config.indexer");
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
    if (
      cfg.keeper.batchSize !== undefined &&
      (typeof cfg.keeper.batchSize !== "number" ||
        !Number.isInteger(cfg.keeper.batchSize) ||
        cfg.keeper.batchSize <= 0)
    ) {
      throw new Error("keeper.batchSize must be a positive integer");
    }
    if (
      cfg.keeper.maxBatchesPerCycle !== undefined &&
      (typeof cfg.keeper.maxBatchesPerCycle !== "number" ||
        !Number.isInteger(cfg.keeper.maxBatchesPerCycle) ||
        cfg.keeper.maxBatchesPerCycle <= 0)
    ) {
      throw new Error("keeper.maxBatchesPerCycle must be a positive integer");
    }
  }

  return cfg as SentinelConfig;
}
