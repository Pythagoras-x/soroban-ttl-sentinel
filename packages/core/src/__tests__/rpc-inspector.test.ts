import { afterEach, describe, expect, it, vi } from "vitest";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import { createRpcServer, withRpcRetry } from "../rpc-utils.js";
import {
  DEFAULT_THRESHOLDS,
  SorobanTtlInspector,
  buildInstanceLedgerKey,
  buildStorageLedgerKey,
  buildWasmLedgerKey,
  classifyTtlStatus,
  getAccountBalanceStroops,
  parseStorageKeySpecs,
} from "../rpc-inspector.js";

const SAMPLE_CONTRACT =
  "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI";
const SAMPLE_ADDRESS =
  "GCZY23Z4M744SXSGBOBYMRQNK3AEJQW2GNIFB275ZAV5GLQAXFNISR2T";
const SAMPLE_WASM_HASH =
  "f9e4e118a1ce6e635dd9e3b640a97e50890d21707967a75f34f50ed9122fbe67";

describe("rpc-inspector XDR builders & status classification", () => {
  it("builds valid XDR ledger keys for instance and wasm", () => {
    const instanceKey = buildInstanceLedgerKey(SAMPLE_CONTRACT);
    expect(instanceKey.type).toBe("contractData");
    expect(instanceKey.toXDR("base64").length).toBeGreaterThan(10);

    const wasmKey = buildWasmLedgerKey(SAMPLE_WASM_HASH);
    expect(wasmKey.type).toBe("contractCode");
  });

  it("builds persistent and temporary storage keys across scalar, vec, and xdr types", () => {
    const kSymbol = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "symbol",
      value: "Config",
    });
    const kString = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "temporary",
      type: "string",
      value: "nonce",
    });
    const kU32 = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "u32",
      value: "7",
    });
    const kU64 = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "u64",
      value: "42",
    });
    const kI128 = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "i128",
      value: "-99",
    });
    const kBytes = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "bytes",
      value: "deadbeef",
    });
    const kAddr = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "address",
      value: SAMPLE_ADDRESS,
    });
    const kVec = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "vec",
      value: JSON.stringify([
        { type: "symbol", value: "Balance" },
        { type: "address", value: SAMPLE_ADDRESS },
      ]),
    });
    const kXdr = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "xdr",
      value: xdr.ScVal.scvU32(9).toXDR("base64"),
    });

    expect(kSymbol.toXDR("base64")).not.toBe(kString.toXDR("base64"));
    expect(kU32.toXDR("base64")).not.toBe(kU64.toXDR("base64"));
    expect(kI128.toXDR("base64")).not.toBe(kBytes.toXDR("base64"));
    expect(kVec.toXDR("base64")).not.toBe(kAddr.toXDR("base64"));
    expect(kXdr.type).toBe("contractData");
  });

  it("parses storage key specs including colons in strings and commas in vec JSON", () => {
    const parsed = parseStorageKeySpecs(
      `persistent:string:url:https://a.b, persistent:vec:[{"type":"symbol","value":"Bal"},{"type":"u32","value":"1"}]`
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      durability: "persistent",
      type: "string",
      value: "url:https://a.b",
    });
    expect(parsed[1].type).toBe("vec");
    expect(() => parseStorageKeySpecs("invalid:symbol:x")).toThrow(
      "Invalid durability"
    );
    expect(() => parseStorageKeySpecs("persistent:badtype:x")).toThrow(
      "Invalid storage key type"
    );
  });

  it("batches >200 keys and uses knownWasmHash fallback when instance is archived", async () => {
    const inspector = new SorobanTtlInspector("testnet");
    vi.spyOn(inspector.server, "getLatestLedger").mockResolvedValue({
      sequence: 1_000_000,
    } as never);

    const wasmKey = buildWasmLedgerKey(SAMPLE_WASM_HASH);
    const getEntriesSpy = vi
      .spyOn(inspector.server, "getLedgerEntries")
      .mockResolvedValueOnce({ entries: [] } as never)
      .mockResolvedValueOnce({ entries: [] } as never)
      .mockResolvedValueOnce({
        entries: [
          {
            key: wasmKey,
            val: xdr.LedgerEntryData.contractCode(
              new xdr.ContractCodeEntry({
                ext: xdr.ContractCodeEntryExt.v0(),
                hash: Buffer.from(SAMPLE_WASM_HASH, "hex"),
                code: Buffer.from([1, 2, 3]),
              })
            ),
            liveUntilLedgerSeq: 1_100_000,
          },
        ],
      } as never);

    const manyKeys = Array.from({ length: 205 }, (_, i) => ({
      durability: "persistent" as const,
      type: "u32" as const,
      value: String(i),
    }));

    const report = await inspector.inspectContract(
      SAMPLE_CONTRACT,
      manyKeys,
      DEFAULT_THRESHOLDS,
      { knownWasmHash: SAMPLE_WASM_HASH }
    );

    // 2 primary batches (200 + 6) + 1 WASM lookup
    expect(getEntriesSpy).toHaveBeenCalledTimes(3);
    expect(report.wasmHash).toBe(SAMPLE_WASM_HASH);
    expect(report.entries[0].foundOnLedger).toBe(false);
    expect(report.entries[0].status).toBe("archived");
    expect(report.entries[1].kind).toBe("wasm");
    expect(report.entries[1].foundOnLedger).toBe(true);
    expect(report.entries[1].status).toBe("warning");
    vi.restoreAllMocks();
  });

  it("classifies TTL health statuses accurately", () => {
    expect(classifyTtlStatus(null)).toBe("archived");
    expect(classifyTtlStatus(0)).toBe("archived");
    expect(classifyTtlStatus(DEFAULT_THRESHOLDS.criticalLedgers)).toBe("critical");
    expect(classifyTtlStatus(DEFAULT_THRESHOLDS.warningLedgers)).toBe("warning");
    expect(classifyTtlStatus(DEFAULT_THRESHOLDS.warningLedgers + 1)).toBe(
      "healthy"
    );
  });

  it("allows http:// RPC URLs via createRpcServer and retries transient errors", async () => {
    const srv = createRpcServer("http://localhost:8000/soroban/rpc");
    expect(srv.serverURL.toString()).toContain("http://localhost:8000");

    let calls = 0;
    const result = await withRpcRetry(
      async () => {
        calls++;
        if (calls < 3) {
          throw new Error("HTTP 503 Service Unavailable");
        }
        return "ok";
      },
      { maxAttempts: 3, baseDelayMs: 1 }
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);

    await expect(
      withRpcRetry(
        async () => {
          throw new Error("Invalid contractId");
        },
        { maxAttempts: 3, baseDelayMs: 1 }
      )
    ).rejects.toThrow("Invalid contractId");
  });

  it("queries account XLM balance in stroops and returns null when missing", async () => {
    const kp = Keypair.random();
    const srv = createRpcServer("https://soroban-testnet.stellar.org");
    vi.spyOn(srv, "getLedgerEntries")
      .mockResolvedValueOnce({
        entries: [
          {
            val: xdr.LedgerEntryData.account(
              new xdr.AccountEntry({
                accountId: kp.xdrPublicKey(),
                balance: xdr.Int64.fromString("250000000"),
                seqNum: xdr.Int64.fromString("1"),
                numSubEntries: 0,
                inflationDest: null,
                flags: 0,
                homeDomain: "",
                thresholds: new Uint8Array(4),
                signers: [],
                ext: xdr.AccountEntryExt.v0(),
              })
            ),
          },
        ],
      } as never)
      .mockResolvedValueOnce({ entries: [] } as never);

    expect(await getAccountBalanceStroops(srv, kp.publicKey())).toBe(250_000_000n);
    expect(await getAccountBalanceStroops(srv, kp.publicKey())).toBeNull();
    vi.restoreAllMocks();
  });

  it("discovers and deduplicates persistent/temporary storage keys from recent transactions", async () => {
    const inspector = new SorobanTtlInspector("testnet");
    const contractAddr = Address.fromString(SAMPLE_CONTRACT).toScAddress();

    const makeEntry = (key: xdr.ScVal, durability: xdr.ContractDataDurability) =>
      new xdr.LedgerEntry({
        lastModifiedLedgerSeq: 1,
        data: xdr.LedgerEntryData.contractData(
          new xdr.ContractDataEntry({
            ext: xdr.ExtensionPoint.v0(),
            contract: contractAddr,
            key,
            durability,
            val: xdr.ScVal.scvU32(1),
          })
        ),
        ext: xdr.LedgerEntryExt.v0(),
      });

    const instanceEntry = makeEntry(
      xdr.ScVal.scvLedgerKeyContractInstance(),
      xdr.ContractDataDurability.persistent
    );
    const configEntry = makeEntry(
      xdr.ScVal.scvSymbol("Config"),
      xdr.ContractDataDurability.persistent
    );
    const nonceEntry = makeEntry(
      xdr.ScVal.scvSymbol("Nonce"),
      xdr.ContractDataDurability.temporary
    );

    const meta = xdr.TransactionMeta.v3(
      new xdr.TransactionMetaV3({
        ext: xdr.ExtensionPoint.v0(),
        txChangesBefore: [],
        operations: [
          new xdr.OperationMeta({
            changes: [
              xdr.LedgerEntryChange.ledgerEntryCreated(instanceEntry),
              xdr.LedgerEntryChange.ledgerEntryCreated(configEntry),
              xdr.LedgerEntryChange.ledgerEntryUpdated(configEntry),
              xdr.LedgerEntryChange.ledgerEntryCreated(nonceEntry),
            ],
          }),
        ],
        txChangesAfter: [],
        sorobanMeta: null,
      })
    );

    vi.spyOn(inspector.server, "getLatestLedger").mockResolvedValue({
      sequence: 2000,
    } as never);
    vi.spyOn(inspector.server, "getTransactions").mockResolvedValue({
      transactions: [{ resultMetaXdr: meta }],
    } as never);

    const keys = await inspector.discoverStorageKeys(SAMPLE_CONTRACT);
    expect(keys).toHaveLength(2);
    expect(keys[0].durability).toBe("persistent");
    expect(keys[0].type).toBe("xdr");
    expect(keys[0].value).toBe(xdr.ScVal.scvSymbol("Config").toXDR("base64"));
    expect(keys[1].durability).toBe("temporary");
    expect(keys[1].value).toBe(xdr.ScVal.scvSymbol("Nonce").toXDR("base64"));
    vi.restoreAllMocks();
  });
});
