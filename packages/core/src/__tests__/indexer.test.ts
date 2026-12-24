import { afterEach, describe, expect, it, vi } from "vitest";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  HorizonHistoryIndexer,
  HttpIndexer,
  MercuryIndexer,
  RpcHistoryIndexer,
  createIndexer,
  extractContractStorageKeysFromMeta,
  formatScValLabel,
  mergeStorageKeys,
} from "../indexer.js";
import { buildStorageLedgerKey } from "../rpc-inspector.js";

const CONTRACT_A =
  "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI";
const CONTRACT_B =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

function makeContractDataChange(
  contractId: string,
  key: xdr.ScVal,
  durability: xdr.ContractDataDurability
): xdr.LedgerEntryChange {
  return xdr.LedgerEntryChange.ledgerEntryCreated(
    new xdr.LedgerEntry({
      lastModifiedLedgerSeq: 100,
      data: xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: xdr.ExtensionPoint.v0(),
          contract: Address.fromString(contractId).toScAddress(),
          key,
          durability,
          val: nativeToScVal(1, { type: "u32" }),
        })
      ),
      ext: xdr.LedgerEntryExt.v0(),
    })
  );
}

function makeMetaBase64(changes: xdr.LedgerEntryChange[]): string {
  const meta = xdr.TransactionMeta.v3(
    new xdr.TransactionMetaV3({
      ext: xdr.ExtensionPoint.v0(),
      txChangesBefore: [],
      operations: [
        new xdr.OperationMeta({
          changes,
        }),
      ],
      txChangesAfter: [],
      sorobanMeta: null,
    })
  );
  return meta.toXDR("base64");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("indexer helpers & providers", () => {
  it("extracts persistent and temporary keys for target contract only, skipping instance", () => {
    const metaB64 = makeMetaBase64([
      makeContractDataChange(
        CONTRACT_A,
        xdr.ScVal.scvLedgerKeyContractInstance(),
        xdr.ContractDataDurability.persistent
      ),
      makeContractDataChange(
        CONTRACT_A,
        nativeToScVal("Vault", { type: "symbol" }),
        xdr.ContractDataDurability.persistent
      ),
      makeContractDataChange(
        CONTRACT_A,
        nativeToScVal("Nonce", { type: "symbol" }),
        xdr.ContractDataDurability.temporary
      ),
      makeContractDataChange(
        CONTRACT_B,
        nativeToScVal("Other", { type: "symbol" }),
        xdr.ContractDataDurability.persistent
      ),
    ]);

    const all = extractContractStorageKeysFromMeta(CONTRACT_A, metaB64);
    expect(all).toHaveLength(2);
    expect(all.map((k) => k.durability)).toEqual(["persistent", "temporary"]);
    expect(all[0].label).toBe("Vault (persistent)");
    expect(all[1].label).toBe("Nonce (temporary)");

    expect(
      formatScValLabel(
        xdr.ScVal.scvVec([
          nativeToScVal("Balance", { type: "symbol" }),
          Address.fromString(
            "GCZY23Z4M744SXSGBOBYMRQNK3AEJQW2GNIFB275ZAV5GLQAXFNISR2T"
          ).toScVal(),
        ])
      )
    ).toBe("Balance(GCZY...SR2T)");

    const persistentOnly = extractContractStorageKeysFromMeta(
      CONTRACT_A,
      metaB64,
      new Set(["persistent"])
    );
    expect(persistentOnly).toHaveLength(1);
    expect(persistentOnly[0].durability).toBe("persistent");
  });

  it("merges and deduplicates manual and discovered keys by canonical LedgerKey XDR", () => {
    const manual = [
      {
        label: "Protocol Config",
        durability: "persistent" as const,
        type: "symbol" as const,
        value: "Config",
      },
    ];
    const discovered = [
      {
        label: "Discovered (persistent)",
        durability: "persistent" as const,
        type: "xdr" as const,
        value: nativeToScVal("Config", { type: "symbol" }).toXDR("base64"),
      },
      {
        label: "Discovered (persistent)",
        durability: "persistent" as const,
        type: "xdr" as const,
        value: nativeToScVal(42, { type: "u64" }).toXDR("base64"),
      },
    ];

    const merged = mergeStorageKeys(CONTRACT_A, manual, discovered);
    expect(merged).toHaveLength(2);
    expect(merged[0].label).toBe("Protocol Config");
    expect(merged[1].type).toBe("xdr");
  });

  it("RpcHistoryIndexer paginates across multiple cursor pages", async () => {
    const indexer = new RpcHistoryIndexer({
      network: "testnet",
      maxPages: 3,
      maxKeys: 100,
    });

    vi.spyOn(indexer.server, "getLatestLedger").mockResolvedValue({
      sequence: 500_000,
    } as never);

    const metaPage1 = makeMetaBase64([
      makeContractDataChange(
        CONTRACT_A,
        nativeToScVal(1, { type: "u32" }),
        xdr.ContractDataDurability.persistent
      ),
    ]);
    const metaPage2 = makeMetaBase64([
      makeContractDataChange(
        CONTRACT_A,
        nativeToScVal(2, { type: "u32" }),
        xdr.ContractDataDurability.persistent
      ),
    ]);

    const getTxsSpy = vi
      .spyOn(indexer.server, "getTransactions")
      .mockResolvedValueOnce({
        transactions: [{ resultMetaXdr: metaPage1 }],
        cursor: "cursor-2",
      } as never)
      .mockResolvedValueOnce({
        transactions: [{ resultMetaXdr: metaPage2 }],
      } as never);

    const result = await indexer.discoverKeys(CONTRACT_A, { limit: 1 });
    expect(getTxsSpy).toHaveBeenCalledTimes(2);
    expect(result.provider).toBe("rpc");
    expect(result.pagesScanned).toBe(2);
    expect(result.keys).toHaveLength(2);
    expect(result.truncated).toBe(false);
  });

  it("HorizonHistoryIndexer paginates Horizon /transactions and extracts keys", async () => {
    const meta1 = makeMetaBase64([
      makeContractDataChange(
        CONTRACT_A,
        nativeToScVal("UserA", { type: "symbol" }),
        xdr.ContractDataDurability.persistent
      ),
    ]);
    const meta2 = makeMetaBase64([
      makeContractDataChange(
        CONTRACT_A,
        nativeToScVal("UserB", { type: "symbol" }),
        xdr.ContractDataDurability.persistent
      ),
    ]);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            _embedded: { records: [{ ledger: 200, result_meta_xdr: meta1 }] },
            _links: {
              next: { href: "https://horizon-testnet.stellar.org/transactions?cursor=p2" },
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            _embedded: { records: [{ ledger: 199, result_meta_xdr: meta2 }] },
            _links: {},
          }),
          { status: 200 }
        )
      );

    const indexer = new HorizonHistoryIndexer({
      network: "testnet",
      maxPages: 5,
    });
    const result = await indexer.discoverKeys(CONTRACT_A, { limit: 1 });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.provider).toBe("horizon");
    expect(result.pagesScanned).toBe(2);
    expect(result.keys).toHaveLength(2);
    expect(result.truncated).toBe(false);
  });

  it("MercuryIndexer queries GraphQL contractData with Bearer auth and pagination", async () => {
    const key1 = nativeToScVal("Pool1", { type: "symbol" }).toXDR("base64");
    const key2 = nativeToScVal("Pool2", { type: "symbol" }).toXDR("base64");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              contractData: {
                edges: [{ node: { scValXdr: key1, durability: "persistent" } }],
                pageInfo: { hasNextPage: true, endCursor: "m2" },
              },
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              contractData: {
                edges: [{ node: { scValXdr: key2, durability: "temporary" } }],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          }),
          { status: 200 }
        )
      );

    const indexer = new MercuryIndexer({
      url: "https://mercury.example.com/graphql",
      apiKey: "secret-token",
    });
    const result = await indexer.discoverKeys(CONTRACT_A);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const firstCallInit = fetchSpy.mock.calls[0][1] as RequestInit;
    expect((firstCallInit.headers as Record<string, string>).Authorization).toBe(
      "Bearer secret-token"
    );
    expect(result.provider).toBe("mercury");
    expect(result.keys).toHaveLength(2);
    expect(result.keys.map((k) => k.durability)).toEqual([
      "persistent",
      "temporary",
    ]);
  });

  it("HttpIndexer normalizes StorageKeySpec and LedgerKey XDR responses", async () => {
    const lkXdr = buildStorageLedgerKey(CONTRACT_A, {
      durability: "persistent",
      type: "u64",
      value: "99",
    }).toXDR("base64");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          keys: [
            {
              label: "Admin",
              durability: "persistent",
              type: "symbol",
              value: "Admin",
            },
            { ledgerKeyXdr: lkXdr },
          ],
          nextCursor: null,
        }),
        { status: 200 }
      )
    );

    const indexer = new HttpIndexer({
      url: "https://indexer.example.com/keys",
    });
    const result = await indexer.discoverKeys(CONTRACT_A);

    expect(result.provider).toBe("http");
    expect(result.keys).toHaveLength(2);
    expect(result.keys[0].label).toBe("Admin");
    expect(result.keys[1].type).toBe("xdr");
  });

  it("createIndexer validates provider requirements and resolves apiKeyEnvVar", () => {
    expect(() => createIndexer({ provider: "mercury" })).toThrow("requires a \"url\"");
    expect(() => createIndexer({ provider: "http" })).toThrow("requires a \"url\"");

    const httpIdx = createIndexer(
      {
        provider: "http",
        url: "https://indexer.example.com/keys",
        apiKeyEnvVar: "MY_IDX_KEY",
      },
      { resolveEnv: (name) => (name === "MY_IDX_KEY" ? "env-secret" : undefined) }
    );
    expect(httpIdx.provider).toBe("http");
  });

  it("HorizonHistoryIndexer scopes queries to /accounts/{accountId}/transactions when accountId is set", async () => {
    const accountId =
      "GCZY23Z4M744SXSGBOBYMRQNK3AEJQW2GNIFB275ZAV5GLQAXFNISR2T";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ _embedded: { records: [] }, _links: {} }),
        { status: 200 }
      )
    );

    const indexer = new HorizonHistoryIndexer({
      network: "testnet",
      accountId,
    });
    await indexer.discoverKeys(CONTRACT_A);
    expect(String(fetchSpy.mock.calls[0][0])).toContain(
      `/accounts/${accountId}/transactions`
    );

    expect(
      () => new HorizonHistoryIndexer({ network: "testnet", accountId: "BAD" })
    ).toThrow("Invalid Horizon accountId");
  });
});
