import { afterEach, describe, expect, it, vi } from "vitest";
import { xdr } from "@stellar/stellar-sdk";
import {
  DEFAULT_THRESHOLDS,
  SorobanTtlInspector,
  buildInstanceLedgerKey,
  buildStorageLedgerKey,
  buildWasmLedgerKey,
  classifyTtlStatus,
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
});
