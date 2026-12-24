import { Address, StrKey, rpc, xdr } from "@stellar/stellar-sdk";
import {
  DEFAULT_RPC_URLS,
  buildStorageLedgerKey,
  isValidContractId,
} from "./rpc-inspector.js";
import { createRpcServer, withRpcRetry } from "./rpc-utils.js";
import type {
  IndexerConfig,
  IndexerProvider,
  KeyDiscoveryOptions,
  KeyDiscoveryResult,
  NetworkPreset,
  StorageKeySpec,
} from "./types.js";

export const DEFAULT_HORIZON_URLS: Record<NetworkPreset, string> = {
  testnet: "https://horizon-testnet.stellar.org",
  mainnet: "https://horizon.stellar.org",
};

const DEFAULT_MAX_PAGES = 10;
const DEFAULT_MAX_KEYS = 1_000;
const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export interface StorageKeyIndexer {
  readonly provider: IndexerProvider;
  discoverKeys(
    contractId: string,
    options?: KeyDiscoveryOptions
  ): Promise<KeyDiscoveryResult>;
}

function shortenAddress(addr: string): string {
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}

/**
 * Format a Soroban `ScVal` storage key into a compact, human-readable label.
 */
export function formatScValLabel(scVal: xdr.ScVal): string {
  try {
    switch (scVal.type) {
      case "scvSymbol":
        return scVal.sym.toString();
      case "scvString":
        return scVal.str.toString();
      case "scvU32":
        return String(scVal.u32);
      case "scvI32":
        return String(scVal.i32);
      case "scvU64":
        return scVal.u64.toString();
      case "scvI64":
        return scVal.i64.toString();
      case "scvBool":
        return String(scVal.b);
      case "scvAddress":
        return shortenAddress(Address.fromScAddress(scVal.address).toString());
      case "scvBytes": {
        const bytes = scVal.bytes.value;
        const hex = Array.from(bytes)
          .slice(0, 8)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        return `0x${bytes.length > 8 ? `${hex}...` : hex}`;
      }
      case "scvVec": {
        const items = (scVal.vec ?? []).map((item) => formatScValLabel(item));
        if (items.length === 2) {
          return `${items[0]}(${items[1]})`;
        }
        return `[${items.join(", ")}]`;
      }
      default:
        return scVal.type.replace(/^scv/, "");
    }
  } catch {
    return "ScVal";
  }
}

/**
 * Extract persistent/temporary contract storage keys for `contractId` from a
 * Soroban `TransactionMeta` XDR (supports v1, v2, v3, v4, and operations).
 */
export function extractContractStorageKeysFromMeta(
  contractId: string,
  rawMeta: xdr.TransactionMeta | string,
  allowedDurabilities?: ReadonlySet<"persistent" | "temporary">
): StorageKeySpec[] {
  let meta: xdr.TransactionMeta;
  try {
    meta =
      typeof rawMeta === "string"
        ? xdr.TransactionMeta.fromXDR(rawMeta, "base64")
        : rawMeta;
  } catch {
    return [];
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
    return [];
  }

  const out: StorageKeySpec[] = [];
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

        if (
          change.type === "ledgerEntryCreated" &&
          change.created?.data?.type === "contractData"
        ) {
          contractDataKey = change.created.data.contractData;
        } else if (
          change.type === "ledgerEntryUpdated" &&
          change.updated?.data?.type === "contractData"
        ) {
          contractDataKey = change.updated.data.contractData;
        } else if (
          change.type === "ledgerEntryState" &&
          change.state?.data?.type === "contractData"
        ) {
          contractDataKey = change.state.data.contractData;
        } else if (
          change.type === "ledgerEntryRestored" &&
          change.restored?.data?.type === "contractData"
        ) {
          contractDataKey = change.restored.data.contractData;
        } else if (
          change.type === "ledgerEntryRemoved" &&
          change.removed?.type === "contractData"
        ) {
          contractDataKey = change.removed.contractData;
        }

        if (!contractDataKey) continue;
        if (contractDataKey.key.type === "scvLedgerKeyContractInstance") {
          continue;
        }

        const addr = Address.fromScAddress(contractDataKey.contract).toString();
        if (addr !== contractId) continue;

        const durability: "persistent" | "temporary" =
          contractDataKey.durability === xdr.ContractDataDurability.temporary
            ? "temporary"
            : "persistent";

        if (allowedDurabilities && !allowedDurabilities.has(durability)) {
          continue;
        }

        const keyXdr = contractDataKey.key.toXDR("base64");
        out.push({
          label: `${formatScValLabel(contractDataKey.key)} (${durability})`,
          durability,
          type: "xdr",
          value: keyXdr,
        });
      } catch {
        // Skip malformed entry changes
      }
    }
  }
  return out;
}

/**
 * Deduplicate and merge multiple `StorageKeySpec[]` lists for a contract by
 * canonical LedgerKey XDR, preserving earlier entries' labels.
 */
export function mergeStorageKeys(
  contractId: string,
  ...lists: ReadonlyArray<ReadonlyArray<StorageKeySpec>>
): StorageKeySpec[] {
  const seen = new Map<string, StorageKeySpec>();
  for (const list of lists) {
    for (const spec of list) {
      let dedupeKey: string;
      try {
        dedupeKey = buildStorageLedgerKey(contractId, spec).toXDR("base64");
      } catch {
        dedupeKey = `${spec.durability}:${spec.type}:${spec.value}`;
      }
      if (!seen.has(dedupeKey)) {
        seen.set(dedupeKey, spec);
      }
    }
  }
  return Array.from(seen.values());
}

function normalizeDurabilitySet(
  durabilities?: Array<"persistent" | "temporary">
): Set<"persistent" | "temporary"> {
  if (!durabilities || durabilities.length === 0) {
    return new Set(["persistent", "temporary"]);
  }
  return new Set(durabilities);
}

function assertValidContract(contractId: string): void {
  if (!isValidContractId(contractId)) {
    throw new Error(`Invalid Soroban contract ID: "${contractId}"`);
  }
}

function normalizeExternalEntry(
  raw: unknown,
  contractId: string,
  allowed: Set<"persistent" | "temporary">
): StorageKeySpec | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  // 1. Direct StorageKeySpec shape: { durability, type, value, label? }
  if (
    (obj.durability === "persistent" || obj.durability === "temporary") &&
    typeof obj.type === "string" &&
    typeof obj.value === "string"
  ) {
    if (!allowed.has(obj.durability)) return null;
    const spec: StorageKeySpec = {
      label: typeof obj.label === "string" ? obj.label : undefined,
      durability: obj.durability,
      type: obj.type as StorageKeySpec["type"],
      value: obj.value,
    };
    // Validate that it builds a valid LedgerKey
    buildStorageLedgerKey(contractId, spec);
    return spec;
  }

  // 2. Base64 LedgerKey XDR shape: { ledgerKeyXdr } or { keyXdr }
  const rawLedgerKeyXdr =
    typeof obj.ledgerKeyXdr === "string"
      ? obj.ledgerKeyXdr
      : typeof obj.keyXdr === "string"
        ? obj.keyXdr
        : null;
  if (rawLedgerKeyXdr) {
    const lk = xdr.LedgerKey.fromXDR(rawLedgerKeyXdr.trim(), "base64");
    if (lk.type !== "contractData") return null;
    const cd = lk.contractData;
    if (cd.key.type === "scvLedgerKeyContractInstance") return null;
    const addr = Address.fromScAddress(cd.contract).toString();
    if (addr !== contractId) return null;
    const durability: "persistent" | "temporary" =
      cd.durability === xdr.ContractDataDurability.temporary
        ? "temporary"
        : "persistent";
    if (!allowed.has(durability)) return null;
    return {
      label:
        typeof obj.label === "string"
          ? obj.label
          : `${formatScValLabel(cd.key)} (${durability})`,
      durability,
      type: "xdr",
      value: cd.key.toXDR("base64"),
    };
  }

  // 3. Base64 ScVal XDR shape (Mercury/Zephyr style): { keyXdr / scValXdr / key, durability }
  const rawScValXdr =
    typeof obj.scValXdr === "string"
      ? obj.scValXdr
      : typeof obj.key === "string"
        ? obj.key
        : null;
  if (rawScValXdr) {
    const durability: "persistent" | "temporary" =
      obj.durability === "temporary" || obj.durability === "Temporary"
        ? "temporary"
        : "persistent";
    if (!allowed.has(durability)) return null;
    const scVal = xdr.ScVal.fromXDR(rawScValXdr.trim(), "base64");
    if (scVal.type === "scvLedgerKeyContractInstance") return null;
    return {
      label:
        typeof obj.label === "string"
          ? obj.label
          : `${formatScValLabel(scVal)} (${durability})`,
      durability,
      type: "xdr",
      value: scVal.toXDR("base64"),
    };
  }

  return null;
}

/**
 * Paginated Soroban RPC `getTransactions` key discovery across multiple pages.
 */
export class RpcHistoryIndexer implements StorageKeyIndexer {
  public readonly provider: IndexerProvider = "rpc";
  public readonly server: rpc.Server;
  private readonly defaultMaxPages: number;
  private readonly defaultMaxKeys: number;
  private readonly defaultStartLedger?: number;
  private readonly defaultDurabilities: Set<"persistent" | "temporary">;

  constructor(options?: {
    network?: NetworkPreset;
    rpcUrl?: string;
    maxPages?: number;
    maxKeys?: number;
    startLedger?: number;
    durabilities?: Array<"persistent" | "temporary">;
  }) {
    const network = options?.network ?? "testnet";
    const url = options?.rpcUrl ?? DEFAULT_RPC_URLS[network];
    this.server = createRpcServer(url);
    this.defaultMaxPages = Math.max(1, options?.maxPages ?? DEFAULT_MAX_PAGES);
    this.defaultMaxKeys = Math.max(1, options?.maxKeys ?? DEFAULT_MAX_KEYS);
    this.defaultStartLedger = options?.startLedger;
    this.defaultDurabilities = normalizeDurabilitySet(options?.durabilities);
  }

  public async discoverKeys(
    contractId: string,
    options?: KeyDiscoveryOptions
  ): Promise<KeyDiscoveryResult> {
    assertValidContract(contractId);
    const maxPages = Math.max(1, options?.maxPages ?? this.defaultMaxPages);
    const maxKeys = Math.max(1, options?.maxKeys ?? this.defaultMaxKeys);
    const limit = Math.max(1, Math.min(200, options?.limit ?? 100));
    const allowed = options?.durabilities
      ? normalizeDurabilitySet(options.durabilities)
      : this.defaultDurabilities;

    let startLedger = options?.startLedger ?? this.defaultStartLedger;
    let cursor = options?.cursor;
    if (!cursor && startLedger === undefined) {
      const latest = await withRpcRetry(() => this.server.getLatestLedger());
      startLedger = Math.max(1, latest.sequence - 1000);
    }

    const discovered = new Map<string, StorageKeySpec>();
    let pagesScanned = 0;
    let truncated = false;

    while (pagesScanned < maxPages && discovered.size < maxKeys) {
      const req: rpc.Api.GetTransactionsRequest = cursor
        ? { pagination: { cursor, limit } }
        : { startLedger: startLedger!, pagination: { limit } };

      const res = await withRpcRetry(() => this.server.getTransactions(req));
      pagesScanned++;

      const txs = res.transactions ?? [];
      for (const tx of txs) {
        const rawMeta = (tx as { resultMetaXdr?: unknown }).resultMetaXdr;
        if (!rawMeta) continue;
        const specs = extractContractStorageKeysFromMeta(
          contractId,
          rawMeta as xdr.TransactionMeta | string,
          allowed
        );
        for (const spec of specs) {
          const dedupeId = `${spec.durability}:${spec.value}`;
          if (!discovered.has(dedupeId)) {
            discovered.set(dedupeId, spec);
            if (discovered.size >= maxKeys) {
              truncated = true;
              break;
            }
          }
        }
        if (discovered.size >= maxKeys) break;
      }

      const nextCursor = (res as { cursor?: string }).cursor;
      if (!nextCursor || nextCursor === cursor || txs.length < limit) {
        cursor = undefined;
        break;
      }
      cursor = nextCursor;
    }

    if (cursor && pagesScanned >= maxPages) {
      truncated = true;
    }

    return {
      contractId,
      provider: this.provider,
      keys: Array.from(discovered.values()),
      pagesScanned,
      truncated,
      nextCursor: cursor,
      discoveredAt: new Date().toISOString(),
    };
  }
}

/**
 * Full-history Stellar Horizon `/transactions` indexer that scans `result_meta_xdr`
 * across paginated Horizon history (retaining far deeper history than Soroban RPC).
 */
export class HorizonHistoryIndexer implements StorageKeyIndexer {
  public readonly provider: IndexerProvider = "horizon";
  public readonly horizonUrl: string;
  private readonly defaultAccountId?: string;
  private readonly defaultMaxPages: number;
  private readonly defaultMaxKeys: number;
  private readonly defaultDurabilities: Set<"persistent" | "temporary">;
  private readonly headers: Record<string, string>;

  constructor(options?: {
    network?: NetworkPreset;
    url?: string;
    accountId?: string;
    headers?: Record<string, string>;
    maxPages?: number;
    maxKeys?: number;
    durabilities?: Array<"persistent" | "temporary">;
  }) {
    const network = options?.network ?? "testnet";
    this.horizonUrl = (options?.url ?? DEFAULT_HORIZON_URLS[network]).replace(
      /\/+$/,
      ""
    );
    if (options?.accountId && !StrKey.isValidEd25519PublicKey(options.accountId)) {
      throw new Error(`Invalid Horizon accountId: "${options.accountId}"`);
    }
    this.defaultAccountId = options?.accountId;
    this.headers = { Accept: "application/json", ...(options?.headers ?? {}) };
    this.defaultMaxPages = Math.max(1, options?.maxPages ?? DEFAULT_MAX_PAGES);
    this.defaultMaxKeys = Math.max(1, options?.maxKeys ?? DEFAULT_MAX_KEYS);
    this.defaultDurabilities = normalizeDurabilitySet(options?.durabilities);
  }

  public async discoverKeys(
    contractId: string,
    options?: KeyDiscoveryOptions
  ): Promise<KeyDiscoveryResult> {
    assertValidContract(contractId);
    const maxPages = Math.max(1, options?.maxPages ?? this.defaultMaxPages);
    const maxKeys = Math.max(1, options?.maxKeys ?? this.defaultMaxKeys);
    const limit = Math.max(1, Math.min(200, options?.limit ?? 200));
    const allowed = options?.durabilities
      ? normalizeDurabilitySet(options.durabilities)
      : this.defaultDurabilities;
    const accountId = options?.accountId ?? this.defaultAccountId;
    if (accountId && !StrKey.isValidEd25519PublicKey(accountId)) {
      throw new Error(`Invalid Horizon accountId: "${accountId}"`);
    }

    const basePath = accountId
      ? `${this.horizonUrl}/accounts/${accountId}/transactions`
      : `${this.horizonUrl}/transactions`;

    const discovered = new Map<string, StorageKeySpec>();
    let pagesScanned = 0;
    let truncated = false;
    let nextUrl: string | undefined = options?.cursor
      ? options.cursor
      : `${basePath}?order=desc&limit=${limit}`;

    while (nextUrl && pagesScanned < maxPages && discovered.size < maxKeys) {
      const currentUrl: string = nextUrl;
      const body = await withRpcRetry(async () => {
        const res = await fetch(currentUrl, {
          headers: this.headers,
          signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
        });
        if (!res.ok) {
          throw new Error(`Horizon HTTP ${res.status} from ${currentUrl}`);
        }
        return (await res.json()) as {
          _embedded?: {
            records?: Array<{
              ledger?: number;
              result_meta_xdr?: string;
            }>;
          };
          _links?: { next?: { href?: string } };
        };
      });

      pagesScanned++;
      const records = body._embedded?.records ?? [];
      for (const rec of records) {
        if (
          options?.startLedger !== undefined &&
          typeof rec.ledger === "number" &&
          rec.ledger < options.startLedger
        ) {
          nextUrl = undefined;
          break;
        }
        if (!rec.result_meta_xdr) continue;
        const specs = extractContractStorageKeysFromMeta(
          contractId,
          rec.result_meta_xdr,
          allowed
        );
        for (const spec of specs) {
          const dedupeId = `${spec.durability}:${spec.value}`;
          if (!discovered.has(dedupeId)) {
            discovered.set(dedupeId, spec);
            if (discovered.size >= maxKeys) {
              truncated = true;
              break;
            }
          }
        }
        if (discovered.size >= maxKeys) break;
      }

      if (!nextUrl || records.length < limit) {
        nextUrl = undefined;
        break;
      }
      const candidateNext = body._links?.next?.href;
      nextUrl =
        candidateNext && candidateNext !== currentUrl
          ? candidateNext
          : undefined;
    }

    if (nextUrl && pagesScanned >= maxPages) {
      truncated = true;
    }

    return {
      contractId,
      provider: this.provider,
      keys: Array.from(discovered.values()),
      pagesScanned,
      truncated,
      nextCursor: nextUrl,
      discoveredAt: new Date().toISOString(),
    };
  }
}

/**
 * Mercury / Zephyr GraphQL-compatible Soroban indexer client.
 * Queries indexed contract data entries for a given `contractId`.
 */
export class MercuryIndexer implements StorageKeyIndexer {
  public readonly provider: IndexerProvider = "mercury";
  public readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly defaultMaxPages: number;
  private readonly defaultMaxKeys: number;
  private readonly defaultDurabilities: Set<"persistent" | "temporary">;

  constructor(options: {
    url: string;
    apiKey?: string;
    headers?: Record<string, string>;
    maxPages?: number;
    maxKeys?: number;
    durabilities?: Array<"persistent" | "temporary">;
  }) {
    if (!options.url?.trim()) {
      throw new Error("MercuryIndexer requires a non-empty url");
    }
    this.url = options.url.trim();
    this.headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
      ...(options.headers ?? {}),
    };
    this.defaultMaxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES);
    this.defaultMaxKeys = Math.max(1, options.maxKeys ?? DEFAULT_MAX_KEYS);
    this.defaultDurabilities = normalizeDurabilitySet(options.durabilities);
  }

  public async discoverKeys(
    contractId: string,
    options?: KeyDiscoveryOptions
  ): Promise<KeyDiscoveryResult> {
    assertValidContract(contractId);
    const maxPages = Math.max(1, options?.maxPages ?? this.defaultMaxPages);
    const maxKeys = Math.max(1, options?.maxKeys ?? this.defaultMaxKeys);
    const limit = Math.max(1, Math.min(500, options?.limit ?? 200));
    const allowed = options?.durabilities
      ? normalizeDurabilitySet(options.durabilities)
      : this.defaultDurabilities;

    const discovered = new Map<string, StorageKeySpec>();
    let pagesScanned = 0;
    let cursor = options?.cursor;
    let truncated = false;

    const query = `
      query SorobanContractDataKeys($contractId: String!, $limit: Int!, $cursor: String) {
        contractData(contractId: $contractId, limit: $limit, after: $cursor) {
          edges {
            node {
              keyXdr
              scValXdr
              ledgerKeyXdr
              durability
              label
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `;

    while (pagesScanned < maxPages && discovered.size < maxKeys) {
      const json = await withRpcRetry(async () => {
        const res = await fetch(this.url, {
          method: "POST",
          headers: this.headers,
          body: JSON.stringify({
            query,
            variables: { contractId, limit, cursor: cursor ?? null },
          }),
          signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
        });
        if (!res.ok) {
          throw new Error(`Mercury indexer HTTP ${res.status} from ${this.url}`);
        }
        return (await res.json()) as {
          data?: {
            contractData?: {
              edges?: Array<{ node?: unknown }>;
              items?: unknown[];
              pageInfo?: { hasNextPage?: boolean; endCursor?: string };
            };
          };
          errors?: Array<{ message?: string }>;
        };
      });

      if (json.errors?.length) {
        throw new Error(
          `Mercury indexer GraphQL error: ${json.errors
            .map((e) => e.message ?? "unknown")
            .join("; ")}`
        );
      }

      pagesScanned++;
      const cd = json.data?.contractData;
      const rawNodes =
        cd?.edges?.map((e) => e.node) ?? cd?.items ?? [];

      for (const node of rawNodes) {
        const spec = normalizeExternalEntry(node, contractId, allowed);
        if (!spec) continue;
        const dedupeId = `${spec.durability}:${spec.value}`;
        if (!discovered.has(dedupeId)) {
          discovered.set(dedupeId, spec);
          if (discovered.size >= maxKeys) {
            truncated = true;
            break;
          }
        }
      }

      const hasNext = Boolean(cd?.pageInfo?.hasNextPage);
      const nextCursor = cd?.pageInfo?.endCursor;
      if (!hasNext || !nextCursor || nextCursor === cursor) {
        cursor = undefined;
        break;
      }
      cursor = nextCursor;
    }

    if (cursor && pagesScanned >= maxPages) {
      truncated = true;
    }

    return {
      contractId,
      provider: this.provider,
      keys: Array.from(discovered.values()),
      pagesScanned,
      truncated,
      nextCursor: cursor,
      discoveredAt: new Date().toISOString(),
    };
  }
}

/**
 * Generic HTTP JSON indexer client for custom SubQuery / Goldsky / Postgres APIs.
 * Expects GET `{url}?contractId=...&limit=...&cursor=...` returning:
 * `{ keys: Array<StorageKeySpec | { ledgerKeyXdr } | { scValXdr, durability }>, nextCursor?: string }`.
 */
export class HttpIndexer implements StorageKeyIndexer {
  public readonly provider: IndexerProvider = "http";
  public readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly defaultMaxPages: number;
  private readonly defaultMaxKeys: number;
  private readonly defaultDurabilities: Set<"persistent" | "temporary">;

  constructor(options: {
    url: string;
    apiKey?: string;
    headers?: Record<string, string>;
    maxPages?: number;
    maxKeys?: number;
    durabilities?: Array<"persistent" | "temporary">;
  }) {
    if (!options.url?.trim()) {
      throw new Error("HttpIndexer requires a non-empty url");
    }
    this.url = options.url.trim();
    this.headers = {
      Accept: "application/json",
      ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
      ...(options.headers ?? {}),
    };
    this.defaultMaxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES);
    this.defaultMaxKeys = Math.max(1, options.maxKeys ?? DEFAULT_MAX_KEYS);
    this.defaultDurabilities = normalizeDurabilitySet(options.durabilities);
  }

  public async discoverKeys(
    contractId: string,
    options?: KeyDiscoveryOptions
  ): Promise<KeyDiscoveryResult> {
    assertValidContract(contractId);
    const maxPages = Math.max(1, options?.maxPages ?? this.defaultMaxPages);
    const maxKeys = Math.max(1, options?.maxKeys ?? this.defaultMaxKeys);
    const limit = Math.max(1, Math.min(1000, options?.limit ?? 200));
    const allowed = options?.durabilities
      ? normalizeDurabilitySet(options.durabilities)
      : this.defaultDurabilities;

    const discovered = new Map<string, StorageKeySpec>();
    let pagesScanned = 0;
    let cursor = options?.cursor;
    let truncated = false;

    while (pagesScanned < maxPages && discovered.size < maxKeys) {
      const target = new URL(this.url);
      target.searchParams.set("contractId", contractId);
      target.searchParams.set("limit", String(limit));
      if (cursor) target.searchParams.set("cursor", cursor);
      if (options?.startLedger !== undefined) {
        target.searchParams.set("startLedger", String(options.startLedger));
      }

      const body = await withRpcRetry(async () => {
        const res = await fetch(target.toString(), {
          headers: this.headers,
          signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
        });
        if (!res.ok) {
          throw new Error(`HTTP indexer error ${res.status} from ${target.toString()}`);
        }
        return (await res.json()) as {
          keys?: unknown[];
          entries?: unknown[];
          data?: unknown[];
          nextCursor?: string | null;
        };
      });

      pagesScanned++;
      const rawItems = body.keys ?? body.entries ?? body.data ?? [];
      for (const item of rawItems) {
        const spec = normalizeExternalEntry(item, contractId, allowed);
        if (!spec) continue;
        const dedupeId = `${spec.durability}:${spec.value}`;
        if (!discovered.has(dedupeId)) {
          discovered.set(dedupeId, spec);
          if (discovered.size >= maxKeys) {
            truncated = true;
            break;
          }
        }
      }

      const nextCursor =
        typeof body.nextCursor === "string" && body.nextCursor
          ? body.nextCursor
          : undefined;
      if (!nextCursor || nextCursor === cursor || rawItems.length === 0) {
        cursor = undefined;
        break;
      }
      cursor = nextCursor;
    }

    if (cursor && pagesScanned >= maxPages) {
      truncated = true;
    }

    return {
      contractId,
      provider: this.provider,
      keys: Array.from(discovered.values()),
      pagesScanned,
      truncated,
      nextCursor: cursor,
      discoveredAt: new Date().toISOString(),
    };
  }
}

/**
 * Instantiate a `StorageKeyIndexer` from an `IndexerConfig`.
 */
export function createIndexer(
  config: IndexerConfig,
  context?: {
    network?: NetworkPreset;
    rpcUrl?: string;
    resolveEnv?: (name: string) => string | undefined;
  }
): StorageKeyIndexer {
  const network = context?.network ?? "testnet";
  const resolvedApiKey =
    config.apiKey ??
    (config.apiKeyEnvVar ? context?.resolveEnv?.(config.apiKeyEnvVar) : undefined);

  switch (config.provider) {
    case "rpc":
      return new RpcHistoryIndexer({
        network,
        rpcUrl: config.url ?? context?.rpcUrl,
        maxPages: config.maxPages,
        maxKeys: config.maxKeys,
        startLedger: config.startLedger,
        durabilities: config.durabilities,
      });
    case "horizon":
      return new HorizonHistoryIndexer({
        network,
        url: config.url,
        accountId: config.accountId,
        headers: config.headers,
        maxPages: config.maxPages,
        maxKeys: config.maxKeys,
        durabilities: config.durabilities,
      });
    case "mercury":
      if (!config.url) {
        throw new Error('Indexer provider "mercury" requires a "url"');
      }
      return new MercuryIndexer({
        url: config.url,
        apiKey: resolvedApiKey,
        headers: config.headers,
        maxPages: config.maxPages,
        maxKeys: config.maxKeys,
        durabilities: config.durabilities,
      });
    case "http":
      if (!config.url) {
        throw new Error('Indexer provider "http" requires a "url"');
      }
      return new HttpIndexer({
        url: config.url,
        apiKey: resolvedApiKey,
        headers: config.headers,
        maxPages: config.maxPages,
        maxKeys: config.maxKeys,
        durabilities: config.durabilities,
      });
    default:
      throw new Error(`Unsupported indexer provider: "${String(config.provider)}"`);
  }
}
