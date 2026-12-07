import { Address, Keypair, StrKey, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { createRpcServer, withRpcRetry } from "./rpc-utils.js";
import type {
  ContractInspectionReport,
  EntryKind,
  EntryTtlReport,
  HealthStatus,
  InspectContractOptions,
  NetworkPreset,
  StorageKeySpec,
  TtlThresholds,
} from "./types.js";

export const LEDGERS_PER_HOUR = 720; // ~5 seconds per ledger
export const LEDGERS_PER_DAY = 17_280;
export const MAX_GET_LEDGER_ENTRIES_BATCH = 200;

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

export function isValidContractId(contractId: string): boolean {
  return StrKey.isValidContract(contractId.trim());
}

export function isValidPublicKey(publicKey: string): boolean {
  return StrKey.isValidEd25519PublicKey(publicKey.trim());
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

const VALID_DURABILITIES = new Set<StorageKeySpec["durability"]>([
  "persistent",
  "temporary",
]);

const VALID_KEY_TYPES = new Set<StorageKeySpec["type"]>([
  "symbol",
  "string",
  "u32",
  "u64",
  "i128",
  "bytes",
  "address",
  "vec",
  "xdr",
]);

/**
 * Build a Soroban ScVal from a typed storage key specification.
 */
export function buildScVal(
  type: StorageKeySpec["type"],
  value: string
): xdr.ScVal {
  switch (type) {
    case "symbol":
      return nativeToScVal(value, { type: "symbol" });
    case "string":
      return nativeToScVal(value, { type: "string" });
    case "u32": {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || n > 0xffff_ffff) {
        throw new Error(`Invalid u32 value: "${value}"`);
      }
      return nativeToScVal(n, { type: "u32" });
    }
    case "u64":
      return nativeToScVal(BigInt(value), { type: "u64" });
    case "i128":
      return nativeToScVal(BigInt(value), { type: "i128" });
    case "bytes":
      return nativeToScVal(hexToBytes(value), { type: "bytes" });
    case "address":
      return Address.fromString(value).toScVal();
    case "vec": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new Error(`Invalid vec JSON: "${value}"`);
      }
      if (!Array.isArray(parsed)) {
        throw new Error(`Vec storage key value must be a JSON array`);
      }
      const items = parsed.map((item) => {
        if (
          !item ||
          typeof item !== "object" ||
          typeof (item as { type?: unknown }).type !== "string" ||
          typeof (item as { value?: unknown }).value !== "string"
        ) {
          throw new Error(
            `Each vec item must be { "type": "...", "value": "..." }`
          );
        }
        const itemType = (item as { type: string }).type as StorageKeySpec["type"];
        if (!VALID_KEY_TYPES.has(itemType)) {
          throw new Error(`Unsupported vec item type: "${itemType}"`);
        }
        return buildScVal(itemType, (item as { value: string }).value);
      });
      return xdr.ScVal.scvVec(items);
    }
    case "xdr":
      return xdr.ScVal.fromXDR(value.trim(), "base64");
    default:
      throw new Error(`Unsupported storage key type: "${String(type)}"`);
  }
}

/**
 * Split comma-separated storage key specs while respecting nested JSON brackets and quotes.
 */
function splitKeySpecSegments(raw: string): string[] {
  const segments: string[] = [];
  let current = "";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (const ch of raw) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      current += ch;
      continue;
    }
    if (!inString) {
      if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) {
        const trimmed = current.trim();
        if (trimmed) segments.push(trimmed);
        current = "";
        continue;
      }
    }
    current += ch;
  }

  const tail = current.trim();
  if (tail) segments.push(tail);
  return segments;
}

/**
 * Parse `<persistent|temporary>:<type>:<value>` comma-separated storage key specs.
 */
export function parseStorageKeySpecs(raw: string): StorageKeySpec[] {
  if (!raw.trim()) return [];

  return splitKeySpecSegments(raw).map((part) => {
    const firstColon = part.indexOf(":");
    const secondColon =
      firstColon === -1 ? -1 : part.indexOf(":", firstColon + 1);
    if (firstColon <= 0 || secondColon <= firstColon + 1) {
      throw new Error(
        `Invalid storage key "${part}". Expected <persistent|temporary>:<type>:<value>`
      );
    }

    const durability = part.slice(0, firstColon).trim();
    const type = part.slice(firstColon + 1, secondColon).trim();
    const value = part.slice(secondColon + 1);

    if (!VALID_DURABILITIES.has(durability as StorageKeySpec["durability"])) {
      throw new Error(
        `Invalid durability "${durability}" in "${part}". Expected "persistent" or "temporary"`
      );
    }
    if (!VALID_KEY_TYPES.has(type as StorageKeySpec["type"])) {
      throw new Error(
        `Invalid storage key type "${type}" in "${part}". Expected one of: ${Array.from(VALID_KEY_TYPES).join(", ")}`
      );
    }
    if (!value) {
      throw new Error(`Missing storage key value in "${part}"`);
    }

    return {
      durability: durability as StorageKeySpec["durability"],
      type: type as StorageKeySpec["type"],
      value,
    };
  });
}

export function buildStorageLedgerKey(
  contractId: string,
  spec: StorageKeySpec
): xdr.LedgerKey {
  if (!VALID_DURABILITIES.has(spec.durability)) {
    throw new Error(`Invalid durability: "${String(spec.durability)}"`);
  }
  const scKey = buildScVal(spec.type, spec.value);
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
  foundOnLedger: boolean;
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
    foundOnLedger: params.foundOnLedger,
    restorable:
      params.kind !== "temporary" &&
      (remainingLedgers === null || remainingLedgers <= 0),
  };
}

/**
 * Query an account's native XLM balance in stroops via Soroban RPC getLedgerEntries.
 * Returns null if the account does not exist on the ledger.
 */
export async function getAccountBalanceStroops(
  server: rpc.Server,
  publicKey: string
): Promise<bigint | null> {
  const kp = Keypair.fromPublicKey(publicKey);
  const accountKey = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: kp.xdrPublicKey() })
  );
  const res = await withRpcRetry(() => server.getLedgerEntries(accountKey));
  const entry = (res.entries ?? [])[0];
  if (!entry || entry.val.type !== "account") {
    return null;
  }
  return BigInt(entry.val.account.balance.toString());
}

export class SorobanTtlInspector {
  public readonly network: NetworkPreset;
  public readonly rpcUrl: string;
  public readonly server: rpc.Server;

  constructor(network: NetworkPreset = "testnet", rpcUrl?: string) {
    this.network = network;
    this.rpcUrl = rpcUrl ?? DEFAULT_RPC_URLS[network];
    this.server = createRpcServer(this.rpcUrl);
  }

  public async inspectContract(
    contractId: string,
    storageKeys: StorageKeySpec[] = [],
    thresholds: TtlThresholds = DEFAULT_THRESHOLDS,
    options?: InspectContractOptions
  ): Promise<ContractInspectionReport> {
    const latest = await withRpcRetry(() => this.server.getLatestLedger());
    const currentLedger = latest.sequence;

    const instanceKey = buildInstanceLedgerKey(contractId);
    const customKeys = storageKeys.map((spec) =>
      buildStorageLedgerKey(contractId, spec)
    );
    const allPrimaryKeys = [instanceKey, ...customKeys];

    const entryMap = new Map<string, rpc.Api.LedgerEntryResult>();
    for (let i = 0; i < allPrimaryKeys.length; i += MAX_GET_LEDGER_ENTRIES_BATCH) {
      const chunk = allPrimaryKeys.slice(i, i + MAX_GET_LEDGER_ENTRIES_BATCH);
      const res = await withRpcRetry(() => this.server.getLedgerEntries(...chunk));
      for (const item of res.entries ?? []) {
        entryMap.set(item.key.toXDR("base64"), item);
      }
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
          foundOnLedger: true,
        })
      );
    } else {
      wasmHash = options?.knownWasmHash ?? null;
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
          foundOnLedger: false,
        })
      );
    }

    // 2. Contract WASM Code entry
    if (wasmHash) {
      const wasmKey = buildWasmLedgerKey(wasmHash);
      const wasmRes = await withRpcRetry(() => this.server.getLedgerEntries(wasmKey));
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
          foundOnLedger: Boolean(wasmItem),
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
          foundOnLedger: Boolean(item),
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

  /**
   * Scan recent RPC transactions to discover active persistent/temporary storage keys
   * touched by a contract (excluding the Contract Instance key).
   */
  public async discoverStorageKeys(
    contractId: string,
    options?: { startLedger?: number; limit?: number }
  ): Promise<StorageKeySpec[]> {
    const startLedger =
      options?.startLedger ??
      Math.max(
        1,
        (await withRpcRetry(() => this.server.getLatestLedger())).sequence - 1000
      );
    const limit = Math.max(1, Math.min(200, options?.limit ?? 100));

    const res = await withRpcRetry(() =>
      this.server.getTransactions({
        startLedger,
        pagination: { limit },
      })
    );

    const discovered = new Map<string, StorageKeySpec>();
    for (const tx of res.transactions ?? []) {
      const rawMeta = (tx as { resultMetaXdr?: unknown }).resultMetaXdr;
      if (!rawMeta) continue;

      let meta: xdr.TransactionMeta;
      try {
        meta =
          typeof rawMeta === "string"
            ? xdr.TransactionMeta.fromXDR(rawMeta, "base64")
            : (rawMeta as xdr.TransactionMeta);
      } catch {
        continue;
      }

      const changeSets: xdr.LedgerEntryChange[][] = [];
      try {
        if (meta.type === "v3" && meta.v3) {
          changeSets.push(meta.v3.txChangesBefore ?? []);
          for (const op of meta.v3.operations ?? []) {
            changeSets.push(op.changes ?? []);
          }
          changeSets.push(meta.v3.txChangesAfter ?? []);
        } else if (meta.type === "v4" && meta.v4) {
          changeSets.push(meta.v4.txChangesBefore ?? []);
          for (const op of meta.v4.operations ?? []) {
            changeSets.push(op.changes ?? []);
          }
          changeSets.push(meta.v4.txChangesAfter ?? []);
        } else if (meta.type === "v2" && meta.v2) {
          changeSets.push(meta.v2.txChangesBefore ?? []);
          for (const op of meta.v2.operations ?? []) {
            changeSets.push(op.changes ?? []);
          }
          changeSets.push(meta.v2.txChangesAfter ?? []);
        } else if (meta.type === "v1" && meta.v1) {
          changeSets.push(meta.v1.txChanges ?? []);
          for (const op of meta.v1.operations ?? []) {
            changeSets.push(op.changes ?? []);
          }
        } else if (meta.type === "operations" && meta.operations) {
          for (const op of meta.operations) {
            changeSets.push(op.changes ?? []);
          }
        }
      } catch {
        continue;
      }

      for (const changes of changeSets) {
        for (const change of changes) {
          try {
            let contractDataKey:
              | {
                  contract: xdr.ScAddress;
                  key: xdr.ScVal;
                  durability: xdr.ContractDataDurability;
                }
              | undefined;

            if (change.type === "ledgerEntryCreated" && change.created?.data?.type === "contractData") {
              contractDataKey = change.created.data.contractData;
            } else if (change.type === "ledgerEntryUpdated" && change.updated?.data?.type === "contractData") {
              contractDataKey = change.updated.data.contractData;
            } else if (change.type === "ledgerEntryState" && change.state?.data?.type === "contractData") {
              contractDataKey = change.state.data.contractData;
            } else if (change.type === "ledgerEntryRestored" && change.restored?.data?.type === "contractData") {
              contractDataKey = change.restored.data.contractData;
            } else if (change.type === "ledgerEntryRemoved" && change.removed?.type === "contractData") {
              contractDataKey = change.removed.contractData;
            }

            if (!contractDataKey) continue;
            if (contractDataKey.key.type === "scvLedgerKeyContractInstance") continue;

            const addr = Address.fromScAddress(contractDataKey.contract).toString();
            if (addr !== contractId) continue;

            const durability: StorageKeySpec["durability"] =
              contractDataKey.durability === xdr.ContractDataDurability.temporary
                ? "temporary"
                : "persistent";
            const keyXdr = contractDataKey.key.toXDR("base64");
            const dedupeId = `${durability}:${keyXdr}`;
            if (!discovered.has(dedupeId)) {
              discovered.set(dedupeId, {
                label: `Discovered (${durability})`,
                durability,
                type: "xdr",
                value: keyXdr,
              });
            }
          } catch {
            // Skip malformed entry changes
          }
        }
      }
    }

    return Array.from(discovered.values());
  }
}
