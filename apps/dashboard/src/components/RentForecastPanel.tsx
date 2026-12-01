import { Coins } from "lucide-react";
import type { ContractRentForecast } from "@soroban-sentinel/core";

interface RentForecastPanelProps {
  forecast: ContractRentForecast;
}

export function RentForecastPanel({ forecast }: RentForecastPanelProps) {
  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">
            XLM State-Rent Cost Forecast
          </h2>
          <p className="text-xs text-slate-400">
            Projected Soroban rent across {forecast.totalBytes.toLocaleString()}{" "}
            tracked bytes (excluding base transaction fee)
          </p>
        </div>
        <Coins className="h-5 w-5 text-amber-400" />
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {forecast.horizons.map((h) => (
          <div
            key={h.days}
            className="rounded-xl border border-slate-800 bg-slate-950/70 p-4"
          >
            <div className="text-xs font-medium text-slate-400">
              {h.days}-Day Horizon
            </div>
            <div className="mt-1.5 text-xl font-bold text-white">
              {h.xlm.toFixed(4)} <span className="text-sm text-amber-400">XLM</span>
            </div>
            <div className="mt-1 font-mono text-[11px] text-slate-500">
              {h.ledgers.toLocaleString()} ledgers
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
