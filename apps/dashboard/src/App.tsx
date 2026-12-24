import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import {
  DEFAULT_THRESHOLDS,
  LEDGERS_PER_DAY,
  SorobanTtlInspector,
  createIndexer,
  fetchNetworkRentParams,
  forecastContractRent,
  mergeStorageKeys,
  parseStorageKeySpecs,
  type ContractInspectionReport,
  type ContractRentForecast,
  type IndexerProvider,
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
  const [knownWasmHash, setKnownWasmHash] = useState("");
  const [warningDays, setWarningDays] = useState(7);
  const [criticalDays, setCriticalDays] = useState(2);
  const [autoRefreshSec, setAutoRefreshSec] = useState<0 | 30 | 60>(0);
  const [indexerProvider, setIndexerProvider] = useState<IndexerProvider>("rpc");
  const [indexerUrl, setIndexerUrl] = useState("");
  const [discovering, setDiscovering] = useState(false);
  const [discoverySummary, setDiscoverySummary] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ContractInspectionReport | null>(null);
  const [forecast, setForecast] = useState<ContractRentForecast | null>(null);

  const requestIdRef = useRef(0);

  const { parsedKeys, keysParseError } = useMemo(() => {
    try {
      return {
        parsedKeys: parseStorageKeySpecs(customKeysRaw) as StorageKeySpec[],
        keysParseError: null as string | null,
      };
    } catch (err) {
      return {
        parsedKeys: [] as StorageKeySpec[],
        keysParseError: err instanceof Error ? err.message : String(err),
      };
    }
  }, [customKeysRaw]);

  const runInspection = useCallback(
    async (
      targetNet: NetworkPreset,
      targetId: string,
      keysText: string,
      rpcOverride: string,
      wasmOverride: string,
      warnDays: number,
      critDays: number
    ) => {
      const trimmedId = targetId.trim();
      if (!trimmedId) return;

      const reqId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const keys = parseStorageKeySpecs(keysText);
        const rpc = rpcOverride.trim() || undefined;
        const wasm = wasmOverride.trim() || undefined;
        const thresholds =
          Number.isFinite(warnDays) &&
          Number.isFinite(critDays) &&
          critDays > 0 &&
          warnDays > critDays
            ? {
                warningLedgers: warnDays * LEDGERS_PER_DAY,
                criticalLedgers: critDays * LEDGERS_PER_DAY,
              }
            : DEFAULT_THRESHOLDS;

        const inspector = new SorobanTtlInspector(targetNet, rpc);
        const [res, rentParams] = await Promise.all([
          inspector.inspectContract(trimmedId, keys, thresholds, {
            knownWasmHash: wasm,
          }),
          fetchNetworkRentParams(inspector.server),
        ]);

        if (reqId !== requestIdRef.current) return;
        setReport(res);
        setForecast(forecastContractRent(res, undefined, rentParams));
      } catch (err) {
        if (reqId !== requestIdRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  const handleDiscoverKeys = useCallback(async () => {
    const trimmedId = contractId.trim();
    if (!trimmedId) return;
    setDiscovering(true);
    setDiscoverySummary(null);
    setError(null);
    try {
      const indexer = createIndexer(
        {
          provider: indexerProvider,
          url: indexerUrl.trim() || undefined,
          maxPages: 5,
          maxKeys: 200,
        },
        {
          network,
          rpcUrl: customRpcUrl.trim() || undefined,
        }
      );
      const res = await indexer.discoverKeys(trimmedId);
      const merged = mergeStorageKeys(trimmedId, parsedKeys, res.keys);
      const serialized = merged
        .map((k) => `${k.durability}:${k.type}:${k.value}`)
        .join(", ");
      setCustomKeysRaw(serialized);
      setDiscoverySummary(
        `Discovered ${res.keys.length} key(s) via ${res.provider} (${res.pagesScanned} page(s))`
      );
      await runInspection(
        network,
        trimmedId,
        serialized,
        customRpcUrl,
        knownWasmHash,
        warningDays,
        criticalDays
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiscovering(false);
    }
  }, [
    contractId,
    indexerProvider,
    indexerUrl,
    network,
    customRpcUrl,
    parsedKeys,
    knownWasmHash,
    warningDays,
    criticalDays,
    runInspection,
  ]);

  useEffect(() => {
    runInspection("testnet", DEFAULT_TESTNET_CONTRACT, "", "", "", 7, 2);
  }, [runInspection]);

  useEffect(() => {
    if (autoRefreshSec === 0) return;
    const timer = setInterval(() => {
      runInspection(
        network,
        contractId,
        customKeysRaw,
        customRpcUrl,
        knownWasmHash,
        warningDays,
        criticalDays
      );
    }, autoRefreshSec * 1000);
    return () => clearInterval(timer);
  }, [
    autoRefreshSec,
    network,
    contractId,
    customKeysRaw,
    customRpcUrl,
    knownWasmHash,
    warningDays,
    criticalDays,
    runInspection,
  ]);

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
            requestIdRef.current++;
            setLoading(false);
            setReport(null);
            setForecast(null);
            setError(null);
            return;
          }
          runInspection(
            nextNet,
            contractId,
            customKeysRaw,
            customRpcUrl,
            knownWasmHash,
            warningDays,
            criticalDays
          );
        }}
      />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-7 sm:px-6">
        <ContractSearchBar
          contractId={contractId}
          customKeysRaw={customKeysRaw}
          customRpcUrl={customRpcUrl}
          knownWasmHash={knownWasmHash}
          indexerProvider={indexerProvider}
          indexerUrl={indexerUrl}
          discovering={discovering}
          discoverySummary={discoverySummary}
          keysParseError={keysParseError}
          loading={loading}
          onContractIdChange={setContractId}
          onCustomKeysChange={setCustomKeysRaw}
          onCustomRpcUrlChange={setCustomRpcUrl}
          onKnownWasmHashChange={setKnownWasmHash}
          onIndexerProviderChange={setIndexerProvider}
          onIndexerUrlChange={setIndexerUrl}
          onDiscoverKeys={handleDiscoverKeys}
          onInspect={() =>
            runInspection(
              network,
              contractId,
              customKeysRaw,
              customRpcUrl,
              knownWasmHash,
              warningDays,
              criticalDays
            )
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
          keysParseError={keysParseError}
          wasmHash={knownWasmHash.trim() || report?.wasmHash}
          warningDays={warningDays}
          criticalDays={criticalDays}
          onWarningDaysChange={setWarningDays}
          onCriticalDaysChange={setCriticalDays}
        />
      </main>
    </div>
  );
}
