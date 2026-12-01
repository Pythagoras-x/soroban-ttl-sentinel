import { describe, expect, it } from "vitest";
import {
  DEFAULT_THRESHOLDS,
  buildInstanceLedgerKey,
  buildStorageLedgerKey,
  buildWasmLedgerKey,
  classifyTtlStatus,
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

  it("builds persistent and temporary storage keys across symbol, string, u64, and address", () => {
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
    const kU64 = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "u64",
      value: "42",
    });
    const kAddr = buildStorageLedgerKey(SAMPLE_CONTRACT, {
      durability: "persistent",
      type: "address",
      value: SAMPLE_ADDRESS,
    });

    expect(kSymbol.toXDR("base64")).not.toBe(kString.toXDR("base64"));
    expect(kU64.toXDR("base64")).not.toBe(kAddr.toXDR("base64"));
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
