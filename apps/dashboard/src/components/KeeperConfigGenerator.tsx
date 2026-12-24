import { useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Plus,
  Shield,
  Trash2,
} from "lucide-react";
import {
  LEDGERS_PER_DAY,
  isValidPublicKey,
  type AlertTarget,
  type IndexerProvider,
  type NetworkPreset,
  type SentinelConfig,
  type StorageKeySpec,
} from "@soroban-sentinel/core";

interface KeeperConfigGeneratorProps {
  contractId: string;
  network: NetworkPreset;
  rpcUrl?: string;
  storageKeys?: StorageKeySpec[];
  keysParseError?: string | null;
  wasmHash?: string | null;
  warningDays: number;
  criticalDays: number;
  onWarningDaysChange: (days: number) => void;
  onCriticalDaysChange: (days: number) => void;
}

export function KeeperConfigGenerator({
  contractId,
  network,
  rpcUrl,
  storageKeys = [],
  keysParseError,
  wasmHash,
  warningDays,
  criticalDays,
  onWarningDaysChange,
  onCriticalDaysChange,
}: KeeperConfigGeneratorProps) {
  const [alertTargets, setAlertTargets] = useState<AlertTarget[]>([
    { type: "slack", url: "https://hooks.slack.com/services/T000/B000/XXXX" },
  ]);
  const [autoExtend, setAutoExtend] = useState(true);
  const [autoRestore, setAutoRestore] = useState(false);
  const [autoDiscover, setAutoDiscover] = useState(true);
  const [indexerProvider, setIndexerProvider] =
    useState<IndexerProvider>("horizon");
  const [sourcePublicKey, setSourcePublicKey] = useState("G...");
  const [extendDays, setExtendDays] = useState(30);
  const [maxFeeStroops, setMaxFeeStroops] = useState(10_000_000);
  const [copied, setCopied] = useState(false);

  const keeperEnabled = autoExtend || autoRestore;
  const validationErrors: string[] = [];
  if (
    !Number.isFinite(warningDays) ||
    !Number.isFinite(criticalDays) ||
    criticalDays <= 0 ||
    warningDays <= criticalDays
  ) {
    validationErrors.push("Warn (days) must be strictly greater than Crit (days) > 0.");
  }
  if (keeperEnabled && !isValidPublicKey(sourcePublicKey)) {
    validationErrors.push(
      "Keeper is enabled: enter a valid 56-character G... Ed25519 public key before running watch."
    );
  }
  if (keysParseError) {
    validationErrors.push(`Custom storage keys error: ${keysParseError}`);
  }

  const config: SentinelConfig = {
    network,
    ...(rpcUrl ? { rpcUrl } : {}),
    warningLedgers: warningDays * LEDGERS_PER_DAY,
    criticalLedgers: criticalDays * LEDGERS_PER_DAY,
    cooldownMs: 3_600_000,
    ...(autoDiscover
      ? {
          indexer: {
            provider: indexerProvider,
            maxPages: 10,
            maxKeys: 1000,
            cacheTtlMs: 900_000,
          },
        }
      : {}),
    alertTargets: alertTargets.filter((t) => t.url.trim().length > 0),
    keeper: {
      enabled: keeperEnabled,
      sourcePublicKey: sourcePublicKey.trim() || "G...",
      secretEnvVar: "SOROBAN_KEEPER_SECRET",
      extendToLedgers: extendDays * LEDGERS_PER_DAY,
      maxFeeStroops,
      minBalanceXlm: 5,
    },
    contracts: [
      {
        label: "Primary Soroban Contract",
        contractId,
        ...(wasmHash ? { wasmHash } : {}),
        storageKeys,
        autoDiscover,
        autoExtend,
        autoRestore,
      },
    ],
  };

  const jsonText = JSON.stringify(config, null, 2);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(jsonText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const blob = new Blob([`${jsonText}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sentinel.config.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Shield className="h-5 w-5 text-emerald-400" />
          <div>
            <h2 className="text-base font-semibold text-white">
              Alert & Auto-Keeper Config Generator
            </h2>
            <p className="text-xs text-slate-400">
              Generate <code className="text-amber-300">sentinel.config.json</code>{" "}
              for <code className="text-amber-300">soroban-sentinel watch</code>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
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
            {copied ? "Copied" : "Copy JSON"}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            Download
          </button>
        </div>
      </div>

      {validationErrors.length > 0 && (
        <div className="mt-4 space-y-1 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          {validationErrors.map((msg) => (
            <div key={msg} className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>{msg}</span>
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-slate-400">Warn (days)</label>
              <input
                type="number"
                min={1}
                value={warningDays}
                onChange={(e) => onWarningDaysChange(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">Crit (days)</label>
              <input
                type="number"
                min={1}
                value={criticalDays}
                onChange={(e) => onCriticalDaysChange(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs text-slate-400">Alert Targets</label>
              <button
                type="button"
                onClick={() =>
                  setAlertTargets((prev) => [
                    ...prev,
                    { type: "webhook", url: "" },
                  ])
                }
                className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <Plus className="h-3 w-3" /> Add Target
              </button>
            </div>
            {alertTargets.map((target, idx) => (
              <div key={idx} className="flex gap-2">
                <select
                  value={target.type}
                  onChange={(e) => {
                    const nextType = e.target.value as AlertTarget["type"];
                    setAlertTargets((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, type: nextType } : item
                      )
                    );
                  }}
                  className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white"
                >
                  <option value="slack">Slack</option>
                  <option value="discord">Discord</option>
                  <option value="webhook">Webhook</option>
                </select>
                <input
                  value={target.url}
                  placeholder="https://..."
                  onChange={(e) => {
                    const nextUrl = e.target.value;
                    setAlertTargets((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, url: nextUrl } : item
                      )
                    );
                  }}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200"
                />
                {alertTargets.length > 1 && (
                  <button
                    type="button"
                    aria-label="Remove alert target"
                    onClick={() =>
                      setAlertTargets((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="rounded-lg border border-slate-700 px-2 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-xs text-slate-400">Keeper (G...)</label>
              <input
                value={sourcePublicKey}
                onChange={(e) => setSourcePublicKey(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">Extend (days)</label>
              <input
                type="number"
                min={1}
                value={extendDays}
                onChange={(e) => setExtendDays(Math.max(1, Number(e.target.value) || 30))}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">Max Fee (stroops)</label>
              <input
                type="number"
                min={100}
                value={maxFeeStroops}
                onChange={(e) => setMaxFeeStroops(Math.max(100, Number(e.target.value) || 10_000_000))}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={autoDiscover}
                onChange={(e) => setAutoDiscover(e.target.checked)}
                className="accent-amber-400"
              />
              Auto-Discover Keys
            </label>
            {autoDiscover && (
              <select
                value={indexerProvider}
                onChange={(e) =>
                  setIndexerProvider(e.target.value as IndexerProvider)
                }
                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
              >
                <option value="horizon">Horizon</option>
                <option value="rpc">Soroban RPC</option>
                <option value="mercury">Mercury</option>
                <option value="http">HTTP</option>
              </select>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={autoExtend}
                onChange={(e) => setAutoExtend(e.target.checked)}
                className="accent-amber-400"
              />
              Auto-Extend (ExtendFootprintTTL)
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={autoRestore}
                onChange={(e) => setAutoRestore(e.target.checked)}
                className="accent-amber-400"
              />
              Auto-Restore (RestoreFootprint)
            </label>
          </div>
        </div>

        <pre className="max-h-60 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-emerald-300">
          {jsonText}
        </pre>
      </div>
    </section>
  );
}
