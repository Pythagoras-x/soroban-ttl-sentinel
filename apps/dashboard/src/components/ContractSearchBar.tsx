import { RefreshCw, Search } from "lucide-react";

interface ContractSearchBarProps {
  contractId: string;
  customKeysRaw: string;
  customRpcUrl: string;
  knownWasmHash: string;
  keysParseError: string | null;
  loading: boolean;
  onContractIdChange: (val: string) => void;
  onCustomKeysChange: (val: string) => void;
  onCustomRpcUrlChange: (val: string) => void;
  onKnownWasmHashChange: (val: string) => void;
  onInspect: () => void;
}

export function ContractSearchBar({
  contractId,
  customKeysRaw,
  customRpcUrl,
  knownWasmHash,
  keysParseError,
  loading,
  onContractIdChange,
  onCustomKeysChange,
  onCustomRpcUrlChange,
  onKnownWasmHashChange,
  onInspect,
}: ContractSearchBarProps) {
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onInspect();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5"
    >
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-3">
          <label className="block text-xs font-medium text-slate-300">
            Soroban Contract ID (C...)
          </label>
          <div className="relative mt-1.5">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              required
              value={contractId}
              onChange={(e) => onContractIdChange(e.target.value)}
              placeholder="CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="lg:col-span-3">
          <label className="block text-xs font-medium text-slate-300">
            Custom Storage Keys (optional)
          </label>
          <input
            value={customKeysRaw}
            onChange={(e) => onCustomKeysChange(e.target.value)}
            placeholder="persistent:symbol:Config, persistent:u64:1"
            className={`mt-1.5 w-full rounded-xl border bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 focus:outline-none ${
              keysParseError
                ? "border-rose-500 focus:border-rose-400"
                : "border-slate-700 focus:border-amber-500"
            }`}
          />
          {keysParseError && (
            <p className="mt-1 text-[11px] text-rose-300">{keysParseError}</p>
          )}
        </div>

        <div className="lg:col-span-2">
          <label className="block text-xs font-medium text-slate-300">
            Known WASM Hash (optional)
          </label>
          <input
            value={knownWasmHash}
            onChange={(e) => onKnownWasmHashChange(e.target.value)}
            placeholder="64-char hex fallback"
            className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
          />
        </div>

        <div className="lg:col-span-2">
          <label className="block text-xs font-medium text-slate-300">
            Custom RPC URL (optional)
          </label>
          <input
            value={customRpcUrl}
            onChange={(e) => onCustomRpcUrlChange(e.target.value)}
            placeholder="https://soroban-testnet.stellar.org"
            className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
          />
        </div>

        <div className="flex items-end lg:col-span-2">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg shadow-amber-500/20 transition hover:bg-amber-400 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "Querying..." : "Inspect Live RPC"}
          </button>
        </div>
      </div>
    </form>
  );
}
