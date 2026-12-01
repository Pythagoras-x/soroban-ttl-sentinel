export type NetworkPreset = "testnet" | "mainnet";
export type HealthStatus = "healthy" | "warning" | "critical" | "archived";
export type EntryKind = "instance" | "wasm" | "persistent" | "temporary";

export interface StorageKeySpec {
  label?: string;
  durability: "persistent" | "temporary";
  type: "symbol" | "string" | "u64" | "address";
  value: string;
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
  unsignedXdr?: string;
  status: "simulated" | "submitted" | "noop";
}

export interface MonitoredContractConfig {
  label?: string;
  contractId: string;
  storageKeys?: StorageKeySpec[];
  autoExtend?: boolean;
  extendToLedgers?: number;
}

export interface SentinelConfig {
  network: NetworkPreset;
  rpcUrl?: string;
  warningLedgers: number;
  criticalLedgers: number;
  cooldownMs?: number;
  alertTargets: AlertTarget[];
  keeper?: {
    enabled: boolean;
    sourcePublicKey?: string;
    secretEnvVar?: string;
    extendToLedgers: number;
  };
  contracts: MonitoredContractConfig[];
}
