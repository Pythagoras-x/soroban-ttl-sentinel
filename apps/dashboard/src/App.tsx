import { useCallback, useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";
import {
  SorobanTtlInspector,
  forecastContractRent,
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

function parseCustomKeys(raw: string): StorageKeySpec[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const [durability, type, value] = part.split(":");
      if (!durability || !type || !value) {
        throw new Error(
          `Invalid storage key "${part}". Expected persistent:symbol:Config`
        );
      }
      return {
        durability: durability as StorageKeySpec["durability"],
        type: type as StorageKeySpec["type"],
        value,
      };
    });
}

export default function App() {
  const [network, setNetwork] = useState<NetworkPreset>("testnet");
  const [contractId, setContractId] = useState(DEFAULT_TESTNET_CONTRACT);
  const [customKeysRaw, setCustomKeysRaw] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ContractInspectionReport | null>(null);
  const [forecast, setForecast] = useState<ContractRentForecast | null>(null);

  const runInspection = useCallback(
    async (targetNet: NetworkPreset, targetId: string, keysText: string) => {
      setLoading(true);
      setError(null);
      try {
        const keys = parseCustomKeys(keysText);
        const inspector = new SorobanTtlInspector(targetNet);
        const res = await inspector.inspectContract(targetId.trim(), keys);
        setReport(res);
        setForecast(forecastContractRent(res));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    runInspection("testnet", DEFAULT_TESTNET_CONTRACT, "");
  }, [runInspection]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Header
        network={network}
        currentLedger={report?.currentLedger ?? null}
        onNetworkChange={(nextNet) => {
          setNetwork(nextNet);
          runInspection(nextNet, contractId, customKeysRaw);
        }}
      />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-7 sm:px-6">
        <ContractSearchBar
          contractId={contractId}
          customKeysRaw={customKeysRaw}
          loading={loading}
          onContractIdChange={setContractId}
          onCustomKeysChange={setCustomKeysRaw}
          onInspect={() => runInspection(network, contractId, customKeysRaw)}
        />

        {error && (
          <div className="flex items-center gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        {report && <TtlEntryTable report={report} />}
        {forecast && <RentForecastPanel forecast={forecast} />}
        <KeeperConfigGenerator contractId={contractId} network={network} />
      </main>
    </div>
  );
}
