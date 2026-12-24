export type NetworkPreset = "testnet" | "mainnet";
export type HealthStatus = "healthy" | "warning" | "critical" | "archived";
export type EntryKind = "instance" | "wasm" | "persistent" | "temporary";

export interface StorageKeySpec {
  label?: string;
  durability: "persistent" | "temporary";
  type:
    | "symbol"
    | "string"
    | "u32"
    | "u64"
    | "i128"
    | "bytes"
    | "address"
    | "vec"
    | "xdr";
  value: string;
}

export interface InspectContractOptions {
  /** Fallback WASM hash (hex) when the contract instance itself is archived. */
  knownWasmHash?: string;
}

export interface TtlThresholds {
  warningLedgers: number;
  criticalLedgers: number;
}

export interface EntryTtlReport {
  keyLabel: string;
  kind: EntryKind;
  contractId: string;
  ledgerKeyXdr: string;
  liveUntilLedger: number | null;
  currentLedger: number;
  remainingLedgers: number | null;
  estimatedHours: number | null;
  estimatedDays: number | null;
  sizeBytes: number;
  status: HealthStatus;
  foundOnLedger?: boolean;
  restorable?: boolean;
}

export interface ContractInspectionReport {
  contractId: string;
  network: NetworkPreset;
  rpcUrl: string;
  currentLedger: number;
  wasmHash: string | null;
  entries: EntryTtlReport[];
  overallStatus: HealthStatus;
  inspectedAt: string;
}

export interface RentHorizonForecast {
  days: number;
  ledgers: number;
  stroops: bigint;
  xlm: number;
}

export interface EntryRentBreakdown {
  keyLabel: string;
  kind: EntryKind;
  sizeBytes: number;
  horizons: RentHorizonForecast[];
}

export interface ContractRentForecast {
  contractId: string;
  totalBytes: number;
  horizons: RentHorizonForecast[];
  entries: EntryRentBreakdown[];
}

export type AlertTargetType = "webhook" | "slack" | "discord";

export interface AlertTarget {
  type: AlertTargetType;
  url: string;
}

export interface AlertRuleConfig {
  warningLedgers: number;
  criticalLedgers: number;
  cooldownMs?: number;
  targets: AlertTarget[];
}

export interface AlertPayload {
  contractId: string;
  network: NetworkPreset;
  overallStatus: HealthStatus;
  currentLedger: number;
  affectedEntries: EntryTtlReport[];
  timestamp: string;
  resolved?: boolean;
}

export interface OperationalAlertPayload {
  severity: "warning" | "critical";
  title: string;
  message: string;
  network: NetworkPreset;
  contractId?: string;
  timestamp: string;
}

export interface AlertDeliveryResult {
  target: AlertTarget;
  sent: boolean;
  skippedReason?: string;
  statusCode?: number;
  error?: string;
}

export interface KeeperResult {
  action: "extend" | "restore";
  dryRun: boolean;
  entryCount: number;
  extendToLedgers?: number;
  estimatedFeeStroops?: string;
  txHash?: string;
  txHashes?: string[];
  unsignedXdr?: string;
  unsignedXdrs?: string[];
  batchCount?: number;
  ledger?: number;
  skippedKeys?: string[];
  error?: string;
  status: "simulated" | "submitted" | "confirmed" | "failed" | "timeout" | "noop";
}

export type IndexerProvider = "rpc" | "horizon" | "mercury" | "http";

export interface IndexerConfig {
  provider: IndexerProvider;
  /** Base endpoint URL (required for mercury/http; optional override for rpc/horizon). */
  url?: string;
  /** Optional environment variable name holding a Bearer/API key for the indexer. */
  apiKeyEnvVar?: string;
  /** Optional static API key (prefer apiKeyEnvVar in production configs). */
  apiKey?: string;
  /** Optional custom HTTP headers. */
  headers?: Record<string, string>;
  /** Maximum pages to scan per discovery run (default: 10). */
  maxPages?: number;
  /** Maximum unique keys to return per contract (default: 1000). */
  maxKeys?: number;
  /** Optional starting ledger for ledger-based indexers (rpc / horizon). */
  startLedger?: number;
  /** Optional Stellar G... account ID to scope Horizon transaction scans. */
  accountId?: string;
  /** Durabilities to include (default: ["persistent", "temporary"]). */
  durabilities?: Array<"persistent" | "temporary">;
  /** Cache TTL in milliseconds for watch daemon discovery (default: 900_000 = 15m). */
  cacheTtlMs?: number;
}

export interface KeyDiscoveryOptions {
  startLedger?: number;
  accountId?: string;
  limit?: number;
  maxPages?: number;
  maxKeys?: number;
  durabilities?: Array<"persistent" | "temporary">;
  cursor?: string;
}

export interface KeyDiscoveryResult {
  contractId: string;
  provider: IndexerProvider;
  keys: StorageKeySpec[];
  pagesScanned: number;
  truncated: boolean;
  nextCursor?: string;
  discoveredAt: string;
}

export interface MonitoredContractConfig {
  label?: string;
  contractId: string;
  wasmHash?: string;
  storageKeys?: StorageKeySpec[];
  autoDiscover?: boolean | IndexerConfig;
  autoExtend?: boolean;
  autoRestore?: boolean;
  extendToLedgers?: number;
}

export interface SentinelConfig {
  network: NetworkPreset;
  networkPassphrase?: string;
  rpcUrl?: string;
  warningLedgers: number;
  criticalLedgers: number;
  cooldownMs?: number;
  stateFile?: string;
  metricsPort?: number;
  indexer?: IndexerConfig;
  alertTargets: AlertTarget[];
  keeper?: {
    enabled: boolean;
    sourcePublicKey?: string;
    secretEnvVar?: string;
    extendToLedgers: number;
    maxFeeStroops?: number;
    minBalanceXlm?: number;
    batchSize?: number;
    maxBatchesPerCycle?: number;
    extendTemporary?: boolean;
  };
  contracts: MonitoredContractConfig[];
}
