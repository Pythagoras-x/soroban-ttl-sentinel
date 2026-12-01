import { LEDGERS_PER_DAY } from "./rpc-inspector.js";
import type {
  ContractInspectionReport,
  ContractRentForecast,
  EntryKind,
  EntryRentBreakdown,
  RentHorizonForecast,
} from "./types.js";

export interface RentRateParams {
  /** Base write fee per 1 KB in stroops (Protocol 20+ baseline ~1,950 stroops/KB). */
  writeFeePerKbStroops: number;
  /** Persistent rent rate denominator (4,096 in Stellar Mainnet config). */
  persistentRateDenominator: number;
  /** Temporary rent rate denominator (2,048 in Stellar Mainnet config — ~2x persistent). */
  temporaryRateDenominator: number;
}

export const DEFAULT_RENT_PARAMS: RentRateParams = {
  writeFeePerKbStroops: 1_950,
  persistentRateDenominator: 4_096,
  temporaryRateDenominator: 2_048,
};

const STROOPS_PER_XLM = 10_000_000;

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
