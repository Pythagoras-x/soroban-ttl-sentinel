import { Activity, ShieldAlert } from "lucide-react";
import type { NetworkPreset } from "@soroban-sentinel/core";

interface HeaderProps {
  network: NetworkPreset;
  currentLedger: number | null;
  onNetworkChange: (network: NetworkPreset) => void;
}

export function Header({
  network,
  currentLedger,
  onNetworkChange,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-600 shadow-lg shadow-amber-500/20">
            <ShieldAlert className="h-5 w-5 text-slate-950" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold tracking-tight text-white">
                Soroban TTL Sentinel
              </span>
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                State Archival Monitor
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Live RPC TTL Inspection, XLM Rent Forecasting & Auto-Keeper
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {currentLedger !== null && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-300">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              Ledger {currentLedger.toLocaleString()}
            </span>
          )}

          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
            {(["testnet", "mainnet"] as const).map((net) => (
              <button
                key={net}
                type="button"
                onClick={() => onNetworkChange(net)}
                className={`rounded-md px-3 py-1 text-xs font-semibold capitalize transition ${
                  network === net
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {net}
              </button>
            ))}
          </div>
        </div>
      </div>
    </header>
  );
}
