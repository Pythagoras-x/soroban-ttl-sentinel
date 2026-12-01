import { Address, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import type {
  ContractInspectionReport,
  EntryKind,
  EntryTtlReport,
  HealthStatus,
  NetworkPreset,
  StorageKeySpec,
  TtlThresholds,
} from "./types.js";

export const LEDGERS_PER_HOUR = 720; // ~5 seconds per ledger
export const LEDGERS_PER_DAY = 17_280;

export const DEFAULT_THRESHOLDS: TtlThresholds = {
  warningLedgers: 120_960, // ~7 days
  criticalLedgers: 34_560, // ~2 days
};

export const DEFAULT_RPC_URLS: Record<NetworkPreset, string> = {
  testnet: "https://soroban-testnet.stellar.org",
  mainnet: "https://mainnet.sorobanrpc.com",
};

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid hex string: ${hex}`);
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function buildInstanceLedgerKey(contractId: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  );
}

export function buildWasmLedgerKey(wasmHashHex: string): xdr.LedgerKey {
  const hashBytes = hexToBytes(wasmHashHex);
  if (hashBytes.length !== 32) {
    throw new Error(
      `Invalid WASM hash length: expected 32 bytes, got ${hashBytes.length}`
    );
  }
  return xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      hash: hashBytes as any,
    })
  );
}

export function buildStorageLedgerKey(
  contractId: string,
  spec: StorageKeySpec
): xdr.LedgerKey {
  let scKey: xdr.ScVal;
  switch (spec.type) {
    case "symbol":
      scKey = nativeToScVal(spec.value, { type: "symbol" });
      break;
    case "string":
      scKey = nativeToScVal(spec.value, { type: "string" });
      break;
    case "u64":
      scKey = nativeToScVal(BigInt(spec.value), { type: "u64" });
      break;
    case "address":
      scKey = Address.fromString(spec.value).toScVal();
      break;
  }

  const durability =
    spec.durability === "temporary"
      ? xdr.ContractDataDurability.temporary
      : xdr.ContractDataDurability.persistent;

  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: scKey,
      durability,
    })
  );
}

export function classifyTtlStatus(
  remainingLedgers: number | null,
  warningLedgers: number = DEFAULT_THRESHOLDS.warningLedgers,
  criticalLedgers: number = DEFAULT_THRESHOLDS.criticalLedgers
): HealthStatus {
  if (remainingLedgers === null || remainingLedgers <= 0) {
    return "archived";
  }
  if (remainingLedgers <= criticalLedgers) {
    return "critical";
  }
  if (remainingLedgers <= warningLedgers) {
    return "warning";
  }
  return "healthy";
}

const STATUS_SEVERITY: Record<HealthStatus, number> = {
  healthy: 0,
  warning: 1,
  critical: 2,
  archived: 3,
};

function worstStatus(statuses: HealthStatus[]): HealthStatus {
  let worst: HealthStatus = "healthy";
  for (const s of statuses) {
    if (STATUS_SEVERITY[s] > STATUS_SEVERITY[worst]) {
      worst = s;
    }
  }
  return worst;
}

function buildEntryReport(params: {
  keyLabel: string;
  kind: EntryKind;
  contractId: string;
  ledgerKey: xdr.LedgerKey;
  currentLedger: number;
  liveUntilLedger: number | null;
  sizeBytes: number;
  thresholds: TtlThresholds;
}): EntryTtlReport {
  const remainingLedgers =
    params.liveUntilLedger !== null
      ? Math.max(0, params.liveUntilLedger - params.currentLedger)
      : null;

  return {
    keyLabel: params.keyLabel,
    kind: params.kind,
    contractId: params.contractId,
    ledgerKeyXdr: params.ledgerKey.toXDR("base64"),
    liveUntilLedger: params.liveUntilLedger,
    currentLedger: params.currentLedger,
    remainingLedgers,
    estimatedHours:
      remainingLedgers !== null
        ? Number((remainingLedgers / LEDGERS_PER_HOUR).toFixed(1))
        : null,
    estimatedDays:
      remainingLedgers !== null
        ? Number((remainingLedgers / LEDGERS_PER_DAY).toFixed(2))
        : null,
    sizeBytes: params.sizeBytes,
    status: classifyTtlStatus(
      remainingLedgers,
      params.thresholds.warningLedgers,
      params.thresholds.criticalLedgers
    ),
  };
}

export class SorobanTtlInspector {
  public readonly network: NetworkPreset;
  public readonly rpcUrl: string;
  public readonly server: rpc.Server;

  constructor(network: NetworkPreset = "testnet", rpcUrl?: string) {
    this.network = network;
    this.rpcUrl = rpcUrl ?? DEFAULT_RPC_URLS[network];
    this.server = new rpc.Server(this.rpcUrl);
  }

  public async inspectContract(
    contractId: string,
    storageKeys: StorageKeySpec[] = [],
    thresholds: TtlThresholds = DEFAULT_THRESHOLDS
  ): Promise<ContractInspectionReport> {
    const latest = await this.server.getLatestLedger();
    const currentLedger = latest.sequence;

    const instanceKey = buildInstanceLedgerKey(contractId);
    const customKeys = storageKeys.map((spec) =>
      buildStorageLedgerKey(contractId, spec)
    );
    const allPrimaryKeys = [instanceKey, ...customKeys];

    const res = await this.server.getLedgerEntries(...allPrimaryKeys);
    const entryMap = new Map<string, rpc.Api.LedgerEntryResult>();
    for (const item of res.entries ?? []) {
      entryMap.set(item.key.toXDR("base64"), item);
    }

    const reports: EntryTtlReport[] = [];

    // 1. Contract Instance entry + extract WASM hash
    const instanceXdr = instanceKey.toXDR("base64");
    const instanceResult = entryMap.get(instanceXdr);
    let wasmHash: string | null = null;

    if (instanceResult) {
      const val = instanceResult.val;
      if (val.type === "contractData") {
        const scVal = val.contractData.val;
        if (scVal.type === "scvContractInstance") {
          const exec = scVal.instance.executable;
          if (exec.type === "contractExecutableWasm") {
            wasmHash = bytesToHex(exec.wasmHash.value);
          }
        }
      }
      reports.push(
        buildEntryReport({
          keyLabel: "Contract Instance",
          kind: "instance",
          contractId,
          ledgerKey: instanceKey,
          currentLedger,
          liveUntilLedger: instanceResult.liveUntilLedgerSeq ?? null,
          sizeBytes: val.toXDR().length,
          thresholds,
        })
      );
    } else {
      reports.push(
        buildEntryReport({
          keyLabel: "Contract Instance",
          kind: "instance",
          contractId,
          ledgerKey: instanceKey,
          currentLedger,
          liveUntilLedger: null,
          sizeBytes: 0,
          thresholds,
        })
      );
    }

    // 2. Contract WASM Code entry
    if (wasmHash) {
      const wasmKey = buildWasmLedgerKey(wasmHash);
      const wasmRes = await this.server.getLedgerEntries(wasmKey);
      const wasmItem = (wasmRes.entries ?? [])[0];
      reports.push(
        buildEntryReport({
          keyLabel: `WASM Bytecode (${wasmHash.slice(0, 8)}...)`,
          kind: "wasm",
          contractId,
          ledgerKey: wasmKey,
          currentLedger,
          liveUntilLedger: wasmItem?.liveUntilLedgerSeq ?? null,
          sizeBytes: wasmItem ? wasmItem.val.toXDR().length : 0,
          thresholds,
        })
      );
    }

    // 3. Custom Persistent / Temporary Storage Keys
    storageKeys.forEach((spec, idx) => {
      const key = customKeys[idx];
      const item = entryMap.get(key.toXDR("base64"));
      reports.push(
        buildEntryReport({
          keyLabel: spec.label ?? `${spec.type}:${spec.value}`,
          kind: spec.durability,
          contractId,
          ledgerKey: key,
          currentLedger,
          liveUntilLedger: item?.liveUntilLedgerSeq ?? null,
          sizeBytes: item ? item.val.toXDR().length : 0,
          thresholds,
        })
      );
    });

    return {
      contractId,
      network: this.network,
      rpcUrl: this.rpcUrl,
      currentLedger,
      wasmHash,
      entries: reports,
      overallStatus: worstStatus(reports.map((r) => r.status)),
      inspectedAt: new Date().toISOString(),
    };
  }
}
