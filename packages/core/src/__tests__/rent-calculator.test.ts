import { describe, expect, it } from "vitest";
import { forecastContractRent, forecastEntryRent } from "../rent-calculator.js";
import type { ContractInspectionReport } from "../types.js";

describe("rent-calculator", () => {
  it("scales rent cost by size, duration, and temporary vs persistent durability", () => {
    const p30 = forecastEntryRent(20_000, 30 * 17_280, "persistent");
    const p60 = forecastEntryRent(20_000, 60 * 17_280, "persistent");
    const t30 = forecastEntryRent(20_000, 30 * 17_280, "temporary");

    expect(p30.stroops).toBeGreaterThan(0n);
    expect(Number(p60.stroops)).toBeCloseTo(Number(p30.stroops) * 2, -1);
    expect(Number(t30.stroops)).toBeGreaterThan(Number(p30.stroops));
  });

  it("forecasts multi-horizon contract rent totals across all tracked entries", () => {
    const report: ContractInspectionReport = {
      contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
      network: "testnet",
      rpcUrl: "https://soroban-testnet.stellar.org",
      currentLedger: 1_000_000,
      wasmHash: "abc",
      overallStatus: "healthy",
      inspectedAt: new Date().toISOString(),
      entries: [
        {
          keyLabel: "Contract Instance",
          kind: "instance",
          contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
          ledgerKeyXdr: "AAAA",
          liveUntilLedger: 1_500_000,
          currentLedger: 1_000_000,
          remainingLedgers: 500_000,
          estimatedHours: 694.4,
          estimatedDays: 28.94,
          sizeBytes: 256,
          status: "healthy",
        },
        {
          keyLabel: "WASM Bytecode",
          kind: "wasm",
          contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
          ledgerKeyXdr: "BBBB",
          liveUntilLedger: 1_500_000,
          currentLedger: 1_000_000,
          remainingLedgers: 500_000,
          estimatedHours: 694.4,
          estimatedDays: 28.94,
          sizeBytes: 20_400,
          status: "healthy",
        },
      ],
    };

    const forecast = forecastContractRent(report, [30, 90, 365]);
    expect(forecast.totalBytes).toBe(20_656);
    expect(forecast.horizons).toHaveLength(3);
    expect(forecast.horizons[2].xlm).toBeGreaterThan(forecast.horizons[0].xlm);
  });
});
