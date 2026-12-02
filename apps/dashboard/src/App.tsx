import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle } from "lucide-react";
import {
  DEFAULT_THRESHOLDS,
  SorobanTtlInspector,
  fetchNetworkRentParams,
  forecastContractRent,
  parseStorageKeySpecs,
  type ContractInspectionReport,
  type ContractRentForecast,
  type NetworkPreset,
  type StorageKeySpec,
} from "@soroban-sentinel/core";
import { Header } from "./components/Header";
import { ContractSearchBar } from "./components/ContractSearchBar";
import { TtlEntryTable } from "./components/TtlEntryTable";
import { RentForecastPanel } from "./components/RentForecastPanel";
import { KeeperConfigGenerator } from "./components/KeeperConfigGenerator";

const DEFAULT_TESTNET_CONTRACT =
  "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI";

export default function App() {
  const [network, setNetwork] = useState<NetworkPreset>("testnet");
  const [customRpcUrl, setCustomRpcUrl] = useState("");
  const [contractId, setContractId] = useState(DEFAULT_TESTNET_CONTRACT);
  const [customKeysRaw, setCustomKeysRaw] = useState("");
  const [autoRefreshSec, setAutoRefreshSec] = useState<0 | 30 | 60>(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ContractInspectionReport | null>(null);
  const [forecast, setForecast] = useState<ContractRentForecast | null>(null);

  const parsedKeys: StorageKeySpec[] = useMemo(() => {
    try {
      return parseStorageKeySpecs(customKeysRaw);
    } catch {
      return [];
    }
  }, [customKeysRaw]);

  const runInspection = useCallback(
    async (
      targetNet: NetworkPreset,
      targetId: string,
      keysText: string,
      rpcOverride: string
    ) => {
      const trimmedId = targetId.trim();
      if (!trimmedId) return;
      setLoading(true);
      setError(null);
      try {
        const keys = parseStorageKeySpecs(keysText);
        const rpc = rpcOverride.trim() || undefined;
        const inspector = new SorobanTtlInspector(targetNet, rpc);
        const [res, rentParams] = await Promise.all([
          inspector.inspectContract(trimmedId, keys, DEFAULT_THRESHOLDS),
          fetchNetworkRentParams(inspector.server),
        ]);
        setReport(res);
        setForecast(forecastContractRent(res, undefined, rentParams));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    runInspection("testnet", DEFAULT_TESTNET_CONTRACT, "", "");
  }, [runInspection]);

  useEffect(() => {
    if (autoRefreshSec === 0) return;
    const timer = setInterval(() => {
      runInspection(network, contractId, customKeysRaw, customRpcUrl);
    }, autoRefreshSec * 1000);
    return () => clearInterval(timer);
  }, [autoRefreshSec, network, contractId, customKeysRaw, customRpcUrl, runInspection]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Header
        network={network}
        currentLedger={report?.currentLedger ?? null}
        autoRefreshSec={autoRefreshSec}
        onAutoRefreshChange={setAutoRefreshSec}
        onNetworkChange={(nextNet) => {
          setNetwork(nextNet);
          if (nextNet === "mainnet" && contractId === DEFAULT_TESTNET_CONTRACT) {
            setReport(null);
            setForecast(null);
            setError(null);
            return;
          }
          runInspection(nextNet, contractId, customKeysRaw, customRpcUrl);
        }}
      />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-7 sm:px-6">
        <ContractSearchBar
          contractId={contractId}
          customKeysRaw={customKeysRaw}
          customRpcUrl={customRpcUrl}
          loading={loading}
          onContractIdChange={setContractId}
          onCustomKeysChange={setCustomKeysRaw}
          onCustomRpcUrlChange={setCustomRpcUrl}
          onInspect={() =>
            runInspection(network, contractId, customKeysRaw, customRpcUrl)
          }
        />

        {error && (
          <div className="flex items-center gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        {report && (
          <TtlEntryTable
            report={report}
            customKeysRaw={customKeysRaw}
            rpcUrl={customRpcUrl.trim() || undefined}
          />
        )}
        {forecast && <RentForecastPanel forecast={forecast} />}
        <KeeperConfigGenerator
          contractId={contractId}
          network={network}
          rpcUrl={customRpcUrl.trim() || undefined}
          storageKeys={parsedKeys}
          wasmHash={report?.wasmHash}
        />
      </main>
    </div>
  );
}
