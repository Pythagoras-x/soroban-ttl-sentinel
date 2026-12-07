import { describe, expect, it, vi } from "vitest";
import { rpc, xdr } from "@stellar/stellar-sdk";
import {
  DEFAULT_RENT_PARAMS,
  fetchNetworkRentParams,
  forecastContractRent,
  forecastEntryRent,
} from "../rent-calculator.js";
import type { ContractInspectionReport } from "../types.js";

describe("rent-calculator", () => {
  it("scales rent cost by size, duration, and temporary vs persistent durability", () => {
    const p30 = forecastEntryRent(20_000, 30 * 17_280, "persistent");
    const p60 = forecastEntryRent(20_000, 60 * 17_280, "persistent");
    const t30 = forecastEntryRent(20_000, 30 * 17_280, "temporary");

    expect(p30.stroops).toBeGreaterThan(0n);
    expect(Number(p60.stroops)).toBeCloseTo(Number(p30.stroops) * 2, -1);
    expect(Number(t30.stroops)).toBeLessThan(Number(p30.stroops));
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

  it("fetches live network rent params and falls back to defaults on error", async () => {
    const mockServer = {
      getLedgerEntries: vi.fn().mockResolvedValueOnce({
        entries: [
          {
            val: xdr.LedgerEntryData.configSetting(
              xdr.ConfigSettingEntry.configSettingStateArchival(
                new xdr.StateArchivalSettings({
                  maxEntryTtl: 1,
                  minTemporaryTtl: 1,
                  minPersistentTtl: 1,
                  persistentRentRateDenominator: xdr.Int64.fromString("5000"),
                  tempRentRateDenominator: xdr.Int64.fromString("80000"),
                  maxEntriesToArchive: 1,
                  liveSorobanStateSizeWindowSampleSize: 1,
                  liveSorobanStateSizeWindowSamplePeriod: 1,
                  evictionScanSize: 1,
                  startingEvictionScanLevel: 1,
                })
              )
            ),
          },
          {
            val: xdr.LedgerEntryData.configSetting(
              xdr.ConfigSettingEntry.configSettingContractLedgerCostV0(
                new xdr.ConfigSettingContractLedgerCostV0({
                  ledgerMaxDiskReadEntries: 1,
                  ledgerMaxDiskReadBytes: 1,
                  ledgerMaxWriteLedgerEntries: 1,
                  ledgerMaxWriteBytes: 1,
                  txMaxDiskReadEntries: 1,
                  txMaxDiskReadBytes: 1,
                  txMaxWriteLedgerEntries: 1,
                  txMaxWriteBytes: 1,
                  feeDiskReadLedgerEntry: xdr.Int64.fromString("1"),
                  feeWriteLedgerEntry: xdr.Int64.fromString("1"),
                  feeDiskRead1Kb: xdr.Int64.fromString("1"),
                  sorobanStateTargetSizeBytes: xdr.Int64.fromString("1"),
                  rentFee1KbSorobanStateSizeLow: xdr.Int64.fromString("2100"),
                  rentFee1KbSorobanStateSizeHigh: xdr.Int64.fromString("5000"),
                  sorobanStateRentFeeGrowthFactor: 1,
                })
              )
            ),
          },
        ],
      }),
    } as unknown as rpc.Server;

    const live = await fetchNetworkRentParams(mockServer);
    expect(live).toEqual({
      writeFeePerKbStroops: 2100,
      persistentRateDenominator: 5000,
      temporaryRateDenominator: 80000,
    });

    const failingServer = {
      getLedgerEntries: vi.fn().mockRejectedValueOnce(new Error("rpc down")),
    } as unknown as rpc.Server;
    const fallback = await fetchNetworkRentParams(failingServer);
    expect(fallback).toEqual(DEFAULT_RENT_PARAMS);
  });

  it("interpolates writeFeePerKbStroops below and above sorobanStateTargetSizeBytes", async () => {
    const makeMockServer = (windowBytes: string[]) =>
      ({
        getLedgerEntries: vi.fn().mockResolvedValueOnce({
          entries: [
            {
              val: xdr.LedgerEntryData.configSetting(
                xdr.ConfigSettingEntry.configSettingContractLedgerCostV0(
                  new xdr.ConfigSettingContractLedgerCostV0({
                    ledgerMaxDiskReadEntries: 1,
                    ledgerMaxDiskReadBytes: 1,
                    ledgerMaxWriteLedgerEntries: 1,
                    ledgerMaxWriteBytes: 1,
                    txMaxDiskReadEntries: 1,
                    txMaxDiskReadBytes: 1,
                    txMaxWriteLedgerEntries: 1,
                    txMaxWriteBytes: 1,
                    feeDiskReadLedgerEntry: xdr.Int64.fromString("1"),
                    feeWriteLedgerEntry: xdr.Int64.fromString("1"),
                    feeDiskRead1Kb: xdr.Int64.fromString("1"),
                    sorobanStateTargetSizeBytes: xdr.Int64.fromString("1000"),
                    rentFee1KbSorobanStateSizeLow: xdr.Int64.fromString("1000"),
                    rentFee1KbSorobanStateSizeHigh: xdr.Int64.fromString("3000"),
                    sorobanStateRentFeeGrowthFactor: 2,
                  })
                )
              ),
            },
            {
              val: xdr.LedgerEntryData.configSetting(
                xdr.ConfigSettingEntry.configSettingLiveSorobanStateSizeWindow(
                  windowBytes.map((b) => xdr.Uint64.fromString(b))
                )
              ),
            },
          ],
        }),
      }) as unknown as rpc.Server;

    // Below target: avg 500 / 1000 => 1000 + (3000 - 1000) * 0.5 = 2000
    const below = await fetchNetworkRentParams(makeMockServer(["400", "600"]));
    expect(below.writeFeePerKbStroops).toBe(2000);

    // Above target: avg 1500 / 1000 => 3000 + (3000 - 1000) * 2 * 0.5 = 5000
    const above = await fetchNetworkRentParams(makeMockServer(["1500"]));
    expect(above.writeFeePerKbStroops).toBe(5000);
  });
});
