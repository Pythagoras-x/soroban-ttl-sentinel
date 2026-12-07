import { useState } from "react";
import { Check, Copy, ExternalLink, Play, Terminal } from "lucide-react";
import {
  LEDGERS_PER_DAY,
  SorobanTtlKeeper,
  type ContractInspectionReport,
  type HealthStatus,
  type KeeperResult,
} from "@soroban-sentinel/core";

interface TtlEntryTableProps {
  report: ContractInspectionReport;
  customKeysRaw?: string;
  rpcUrl?: string;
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

export function TtlEntryTable({
  report,
  customKeysRaw,
  rpcUrl,
}: TtlEntryTableProps) {
  const [copied, setCopied] = useState(false);
  const [sourcePublicKey, setSourcePublicKey] = useState("");
  const [extendDays, setExtendDays] = useState(30);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<KeeperResult | null>(null);
  const [copiedXdrIdx, setCopiedXdrIdx] = useState<number | null>(null);

  const keysPart = customKeysRaw?.trim() ? ` --keys "${customKeysRaw.trim()}"` : "";
  const rpcPart = rpcUrl ? ` --rpc ${rpcUrl}` : "";
  const cliCmd = `soroban-sentinel extend ${report.contractId} --network ${report.network}${rpcPart}${keysPart} --extend-to ${extendDays * LEDGERS_PER_DAY} --source <YOUR_G_ADDRESS>`;

  const liveKeys = report.entries
    .filter((e) => e.status !== "archived")
    .map((e) => e.ledgerKeyXdr);
  const archivedRestorableKeys = report.entries
    .filter((e) => e.status === "archived" && e.kind !== "temporary")
    .map((e) => e.ledgerKeyXdr);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(cliCmd);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSimulate = async (action: "extend" | "restore") => {
    const source = sourcePublicKey.trim();
    if (!source.startsWith("G")) {
      setSimError("Enter a valid G... Stellar public key to simulate.");
      return;
    }
    setSimulating(true);
    setSimError(null);
    setSimResult(null);
    try {
      const keeper = new SorobanTtlKeeper(report.network, report.rpcUrl);
      const res =
        action === "extend"
          ? await keeper.extendEntries({
              ledgerKeysXdr: liveKeys,
              extendToLedgers: extendDays * LEDGERS_PER_DAY,
              sourcePublicKey: source,
              dryRun: true,
            })
          : await keeper.restoreEntries({
              ledgerKeysXdr: archivedRestorableKeys,
              sourcePublicKey: source,
              dryRun: true,
            });
      setSimResult(res);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : String(err));
    } finally {
      setSimulating(false);
    }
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

      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1">
            <label className="block text-[11px] font-medium text-slate-400">
              In-Browser Dry-Run Simulation — Source Account (G...)
            </label>
            <input
              value={sourcePublicKey}
              onChange={(e) => setSourcePublicKey(e.target.value)}
              placeholder="G..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <div className="w-28">
            <label className="block text-[11px] font-medium text-slate-400">
              Extend (days)
            </label>
            <input
              type="number"
              min={1}
              value={extendDays}
              onChange={(e) => setExtendDays(Math.max(1, Number(e.target.value) || 30))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
            />
          </div>
          <button
            type="button"
            disabled={simulating || liveKeys.length === 0}
            onClick={() => handleSimulate("extend")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {simulating ? "Simulating..." : "Simulate Extend"}
          </button>
          {archivedRestorableKeys.length > 0 && (
            <button
              type="button"
              disabled={simulating}
              onClick={() => handleSimulate("restore")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              Simulate Restore ({archivedRestorableKeys.length})
            </button>
          )}
        </div>

        {simError && (
          <p className="mt-2 text-xs text-rose-300">{simError}</p>
        )}

        {simResult && (
          <div className="mt-3 space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-emerald-300">
                Simulated {simResult.action.toUpperCase()} ({simResult.entryCount}{" "}
                {simResult.entryCount === 1 ? "entry" : "entries"}
                {simResult.batchCount && simResult.batchCount > 1
                  ? `, ${simResult.batchCount} batches`
                  : ""}
                ) — Est. Fee:{" "}
                {simResult.estimatedFeeStroops
                  ? `${(Number(simResult.estimatedFeeStroops) / 10_000_000).toFixed(6)} XLM (${simResult.estimatedFeeStroops} stroops)`
                  : "0 stroops"}
              </span>
              {(simResult.unsignedXdrs?.length || simResult.unsignedXdr) && (
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    simResult.unsignedXdrs ??
                    (simResult.unsignedXdr ? [simResult.unsignedXdr] : [])
                  ).map((xdrStr, idx, arr) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(xdrStr);
                        setCopiedXdrIdx(idx);
                        setTimeout(() => setCopiedXdrIdx(null), 2000);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                    >
                      {copiedXdrIdx === idx ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedXdrIdx === idx
                        ? arr.length > 1
                          ? `Copied Batch ${idx + 1}`
                          : "Copied XDR"
                        : arr.length > 1
                          ? `Copy Batch ${idx + 1} XDR`
                          : "Copy Unsigned XDR"}
                    </button>
                  ))}
                  <a
                    href="https://lab.stellar.org/xdr/view"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-[11px] text-amber-300 hover:bg-slate-800"
                  >
                    Stellar Lab <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
