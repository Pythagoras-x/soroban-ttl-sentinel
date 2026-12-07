import { rpc, xdr } from "@stellar/stellar-sdk";
import { LEDGERS_PER_DAY } from "./rpc-inspector.js";
import { withRpcRetry } from "./rpc-utils.js";
import type {
  ContractInspectionReport,
  ContractRentForecast,
  EntryKind,
  EntryRentBreakdown,
  RentHorizonForecast,
} from "./types.js";

export interface RentRateParams {
  /** Base write/rent fee per 1 KB in stroops (Protocol 20+ baseline ~1,950 stroops/KB). */
  writeFeePerKbStroops: number;
  /** Persistent rent rate denominator (4,096 in Stellar Mainnet config). */
  persistentRateDenominator: number;
  /** Temporary rent rate denominator (65,536 in Stellar Mainnet config — 16x cheaper than persistent). */
  temporaryRateDenominator: number;
}

export const DEFAULT_RENT_PARAMS: RentRateParams = {
  writeFeePerKbStroops: 1_950,
  persistentRateDenominator: 4_096,
  temporaryRateDenominator: 65_536,
};

const STROOPS_PER_XLM = 10_000_000;

/**
 * Fetch live Soroban state-rent parameters from on-chain ConfigSetting entries,
 * falling back to DEFAULT_RENT_PARAMS on any missing field or RPC error.
 */
export async function fetchNetworkRentParams(
  server: rpc.Server
): Promise<RentRateParams> {
  const params: RentRateParams = { ...DEFAULT_RENT_PARAMS };
  try {
    const archivalKey = xdr.LedgerKey.configSetting(
      new xdr.LedgerKeyConfigSetting({
        configSettingId: xdr.ConfigSettingId.configSettingStateArchival,
      })
    );
    const ledgerCostKey = xdr.LedgerKey.configSetting(
      new xdr.LedgerKeyConfigSetting({
        configSettingId: xdr.ConfigSettingId.configSettingContractLedgerCostV0,
      })
    );
    const stateWindowKey = xdr.LedgerKey.configSetting(
      new xdr.LedgerKeyConfigSetting({
        configSettingId: xdr.ConfigSettingId.configSettingLiveSorobanStateSizeWindow,
      })
    );

    const res = await withRpcRetry(() =>
      server.getLedgerEntries(archivalKey, ledgerCostKey, stateWindowKey)
    );

    let feeLow: number | null = null;
    let feeHigh: number | null = null;
    let targetSizeBytes: number | null = null;
    let growthFactor: number | null = null;
    let avgLiveStateSize: number | null = null;

    for (const item of res.entries ?? []) {
      const val = item.val;
      if (val.type !== "configSetting") continue;
      const cs = val.configSetting;
      if (cs.type === "configSettingStateArchival") {
        const persistentDenom = Number(
          cs.stateArchivalSettings.persistentRentRateDenominator.toString()
        );
        const tempDenom = Number(
          cs.stateArchivalSettings.tempRentRateDenominator.toString()
        );
        if (Number.isFinite(persistentDenom) && persistentDenom > 0) {
          params.persistentRateDenominator = persistentDenom;
        }
        if (Number.isFinite(tempDenom) && tempDenom > 0) {
          params.temporaryRateDenominator = tempDenom;
        }
      } else if (cs.type === "configSettingContractLedgerCostV0") {
        const cost = cs.contractLedgerCost;
        const low = Number(cost.rentFee1KbSorobanStateSizeLow.toString());
        const high = Number(cost.rentFee1KbSorobanStateSizeHigh.toString());
        const target = Number(cost.sorobanStateTargetSizeBytes.toString());
        const factor = Number(cost.sorobanStateRentFeeGrowthFactor);

        if (Number.isFinite(low) && low > 0) {
          feeLow = low;
          params.writeFeePerKbStroops = low;
        }
        if (Number.isFinite(high) && high > 0) {
          feeHigh = high;
        }
        if (Number.isFinite(target) && target > 0) {
          targetSizeBytes = target;
        }
        if (Number.isFinite(factor) && factor >= 0) {
          growthFactor = factor;
        }
      } else if (cs.type === "configSettingLiveSorobanStateSizeWindow") {
        const samples = cs.liveSorobanStateSizeWindow ?? [];
        if (samples.length > 0) {
          let sum = 0;
          for (const sample of samples) {
            sum += Number(sample.toString());
          }
          const avg = sum / samples.length;
          if (Number.isFinite(avg) && avg > 0) {
            avgLiveStateSize = avg;
          }
        }
      }
    }

    if (
      feeLow !== null &&
      feeHigh !== null &&
      targetSizeBytes !== null &&
      targetSizeBytes > 0 &&
      avgLiveStateSize !== null
    ) {
      let interpolated: number;
      if (avgLiveStateSize <= targetSizeBytes) {
        interpolated =
          feeLow + (feeHigh - feeLow) * (avgLiveStateSize / targetSizeBytes);
      } else {
        const factor = growthFactor ?? 1;
        interpolated =
          feeHigh +
          (feeHigh - feeLow) *
            factor *
            ((avgLiveStateSize - targetSizeBytes) / targetSizeBytes);
      }
      if (Number.isFinite(interpolated) && interpolated > 0) {
        params.writeFeePerKbStroops = Math.round(interpolated);
      }
    }
  } catch {
    // Fall back to DEFAULT_RENT_PARAMS when RPC does not expose ConfigSetting entries
  }
  return params;
}

/**
 * Estimate Soroban state-rent cost in stroops and XLM for extending an entry's TTL.
 */
export function forecastEntryRent(
  sizeBytes: number,
  extendLedgers: number,
  kind: EntryKind,
  params: RentRateParams = DEFAULT_RENT_PARAMS
): { stroops: bigint; xlm: number } {
  if (sizeBytes <= 0 || extendLedgers <= 0) {
    return { stroops: 0n, xlm: 0 };
  }

  const denominator =
    kind === "temporary"
      ? params.temporaryRateDenominator
      : params.persistentRateDenominator;

  if (denominator <= 0 || params.writeFeePerKbStroops <= 0) {
    throw new Error("Rent rate parameters must be positive");
  }

  // Rent = ceil(sizeBytes * extendLedgers * writeFeePerKb / (1024 * denominator))
  const numerator =
    BigInt(sizeBytes) * BigInt(extendLedgers) * BigInt(params.writeFeePerKbStroops);
  const divisor = BigInt(1024) * BigInt(denominator);
  const stroops = (numerator + divisor - 1n) / divisor;

  return {
    stroops,
    xlm: Number(stroops) / STROOPS_PER_XLM,
  };
}

/**
 * Forecast total XLM state-rent across 30 / 90 / 180 / 365-day horizons for a contract.
 */
export function forecastContractRent(
  report: ContractInspectionReport,
  horizonsDays: number[] = [30, 90, 180, 365],
  params: RentRateParams = DEFAULT_RENT_PARAMS
): ContractRentForecast {
  const totalBytes = report.entries.reduce((sum, e) => sum + e.sizeBytes, 0);

  const entries: EntryRentBreakdown[] = report.entries.map((entry) => ({
    keyLabel: entry.keyLabel,
    kind: entry.kind,
    sizeBytes: entry.sizeBytes,
    horizons: horizonsDays.map((days) => {
      const ledgers = days * LEDGERS_PER_DAY;
      const { stroops, xlm } = forecastEntryRent(
        entry.sizeBytes,
        ledgers,
        entry.kind,
        params
      );
      return { days, ledgers, stroops, xlm };
    }),
  }));

  const horizons: RentHorizonForecast[] = horizonsDays.map((days, idx) => {
    const ledgers = days * LEDGERS_PER_DAY;
    const stroops = entries.reduce(
      (sum, entry) => sum + entry.horizons[idx].stroops,
      0n
    );
    return {
      days,
      ledgers,
      stroops,
      xlm: Number(stroops) / STROOPS_PER_XLM,
    };
  });

  return {
    contractId: report.contractId,
    totalBytes,
    horizons,
    entries,
  };
}
