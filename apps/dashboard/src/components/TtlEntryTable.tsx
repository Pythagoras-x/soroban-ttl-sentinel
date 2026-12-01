import { useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import type { ContractInspectionReport, HealthStatus } from "@soroban-sentinel/core";

interface TtlEntryTableProps {
  report: ContractInspectionReport;
}

const STATUS_BADGE: Record<HealthStatus, string> = {
  healthy: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  warning: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  critical: "border-orange-500/30 bg-orange-500/10 text-orange-300",
  archived: "border-rose-500/30 bg-rose-500/10 text-rose-300",
};

const BAR_COLOR: Record<HealthStatus, string> = {
  healthy: "bg-emerald-400",
  warning: "bg-amber-400",
  critical: "bg-orange-500",
  archived: "bg-rose-500",
};

export function TtlEntryTable({ report }: TtlEntryTableProps) {
  const [copied, setCopied] = useState(false);
  const cliCmd = `npx @soroban-sentinel/cli extend ${report.contractId} --network ${report.network} --extend-to 518400 --source <YOUR_G_ADDRESS>`;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(cliCmd);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-white">
              Tracked Ledger Entries
            </h2>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase ${
                STATUS_BADGE[report.overallStatus]
              }`}
            >
              {report.overallStatus}
            </span>
          </div>
          {report.wasmHash && (
            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
              WASM: {report.wasmHash}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Copy className="h-3.5 w-3.5 text-amber-400" />
          )}
          {copied ? "Copied Extend CLI" : "Copy Extend Command"}
        </button>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-slate-400">
              <th className="pb-2.5 font-medium">Entry</th>
              <th className="pb-2.5 font-medium">Kind</th>
              <th className="pb-2.5 font-medium">Live Until</th>
              <th className="pb-2.5 font-medium">Remaining TTL</th>
              <th className="pb-2.5 font-medium">Size</th>
              <th className="pb-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {report.entries.map((entry) => {
              const daysPct =
                entry.estimatedDays !== null
                  ? Math.min(100, Math.max(3, (entry.estimatedDays / 30) * 100))
                  : 0;

              return (
                <tr key={entry.ledgerKeyXdr}>
                  <td className="py-3 pr-3 font-medium text-white">
                    {entry.keyLabel}
                  </td>
                  <td className="py-3 pr-3">
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {entry.kind}
                    </span>
                  </td>
                  <td className="py-3 pr-3 font-mono text-slate-300">
                    {entry.liveUntilLedger !== null
                      ? entry.liveUntilLedger.toLocaleString()
                      : "—"}
                  </td>
                  <td className="py-3 pr-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-slate-200">
                        {entry.remainingLedgers !== null
                          ? `${entry.remainingLedgers.toLocaleString()} (~${entry.estimatedDays}d)`
                          : "Archived"}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full rounded-full ${BAR_COLOR[entry.status]}`}
                        style={{ width: `${daysPct}%` }}
                      />
                    </div>
                  </td>
                  <td className="py-3 pr-3 font-mono text-slate-400">
                    {entry.sizeBytes.toLocaleString()} B
                  </td>
                  <td className="py-3">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                        STATUS_BADGE[entry.status]
                      }`}
                    >
                      {entry.status}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 font-mono text-[11px] text-slate-400">
        <Terminal className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span className="truncate">{cliCmd}</span>
      </div>
    </section>
  );
}
