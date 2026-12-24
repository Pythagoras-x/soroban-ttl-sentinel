import http from "node:http";
import type { ContractInspectionReport, HealthStatus } from "@soroban-sentinel/core";

export interface MetricsSnapshot {
  lastCycleTimestampMs: number | null;
  lastCycleSuccess: boolean;
  keeperBalanceXlm: number | null;
  keeperRuns: Record<string, number>;
  reports: ContractInspectionReport[];
}

const STATUS_CODE: Record<HealthStatus, number> = {
  healthy: 0,
  warning: 1,
  critical: 2,
  archived: 3,
};

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export interface RenderMetricsOptions {
  /** Maximum per-entry metric pairs to emit per contract (default: 200). */
  maxEntryMetricsPerContract?: number;
}

export function renderPrometheusMetrics(
  snapshot: MetricsSnapshot,
  options?: RenderMetricsOptions
): string {
  const maxEntries = options?.maxEntryMetricsPerContract ?? 200;
  const lines: string[] = [];

  lines.push(
    "# HELP soroban_sentinel_last_cycle_timestamp_seconds Unix timestamp of the last completed watch cycle."
  );
  lines.push("# TYPE soroban_sentinel_last_cycle_timestamp_seconds gauge");
  if (snapshot.lastCycleTimestampMs !== null) {
    lines.push(
      `soroban_sentinel_last_cycle_timestamp_seconds ${(
        snapshot.lastCycleTimestampMs / 1000
      ).toFixed(3)}`
    );
  }

  lines.push(
    "# HELP soroban_sentinel_last_cycle_success Whether the last watch cycle succeeded (1) or had errors (0)."
  );
  lines.push("# TYPE soroban_sentinel_last_cycle_success gauge");
  lines.push(
    `soroban_sentinel_last_cycle_success ${snapshot.lastCycleSuccess ? 1 : 0}`
  );

  if (snapshot.keeperBalanceXlm !== null) {
    lines.push(
      "# HELP soroban_sentinel_keeper_balance_xlm Native XLM balance of the keeper account."
    );
    lines.push("# TYPE soroban_sentinel_keeper_balance_xlm gauge");
    lines.push(
      `soroban_sentinel_keeper_balance_xlm ${snapshot.keeperBalanceXlm.toFixed(7)}`
    );
  }

  lines.push(
    "# HELP soroban_sentinel_keeper_runs_total Total keeper executions by action and status."
  );
  lines.push("# TYPE soroban_sentinel_keeper_runs_total counter");
  for (const [key, count] of Object.entries(snapshot.keeperRuns)) {
    const [action, status] = key.split(":");
    lines.push(
      `soroban_sentinel_keeper_runs_total{action="${escapeLabel(
        action
      )}",status="${escapeLabel(status)}"} ${count}`
    );
  }

  lines.push(
    "# HELP soroban_sentinel_contract_status Overall health status per contract (0=healthy, 1=warning, 2=critical, 3=archived)."
  );
  lines.push("# TYPE soroban_sentinel_contract_status gauge");
  lines.push(
    "# HELP soroban_sentinel_contract_entries_total Number of tracked entries per contract and health status."
  );
  lines.push("# TYPE soroban_sentinel_contract_entries_total gauge");
  lines.push(
    "# HELP soroban_sentinel_contract_min_remaining_ledgers Minimum remaining TTL in ledgers across tracked entries for each contract."
  );
  lines.push("# TYPE soroban_sentinel_contract_min_remaining_ledgers gauge");

  for (const report of snapshot.reports) {
    const contractLabels = `contract="${escapeLabel(
      report.contractId
    )}",network="${escapeLabel(report.network)}"`;
    lines.push(
      `soroban_sentinel_contract_status{${contractLabels}} ${
        STATUS_CODE[report.overallStatus]
      }`
    );

    const counts: Record<HealthStatus, number> = {
      healthy: 0,
      warning: 0,
      critical: 0,
      archived: 0,
    };
    let minRemaining = Infinity;
    for (const entry of report.entries) {
      counts[entry.status]++;
      const rem = entry.remainingLedgers ?? 0;
      if (rem < minRemaining) minRemaining = rem;
    }
    for (const status of Object.keys(counts) as HealthStatus[]) {
      lines.push(
        `soroban_sentinel_contract_entries_total{${contractLabels},status="${status}"} ${counts[status]}`
      );
    }
    if (report.entries.length > 0) {
      lines.push(
        `soroban_sentinel_contract_min_remaining_ledgers{${contractLabels}} ${minRemaining}`
      );
    }
  }

  lines.push(
    "# HELP soroban_sentinel_entry_remaining_ledgers Remaining TTL in ledgers for each tracked entry (0 if archived)."
  );
  lines.push("# TYPE soroban_sentinel_entry_remaining_ledgers gauge");
  lines.push(
    "# HELP soroban_sentinel_entry_status Health status (0=healthy, 1=warning, 2=critical, 3=archived)."
  );
  lines.push("# TYPE soroban_sentinel_entry_status gauge");

  for (const report of snapshot.reports) {
    const cappedEntries = report.entries.slice(0, Math.max(0, maxEntries));
    for (const entry of cappedEntries) {
      const labels = `contract="${escapeLabel(
        report.contractId
      )}",network="${escapeLabel(report.network)}",entry="${escapeLabel(
        entry.keyLabel
      )}",kind="${escapeLabel(entry.kind)}"`;
      lines.push(
        `soroban_sentinel_entry_remaining_ledgers{${labels}} ${
          entry.remainingLedgers ?? 0
        }`
      );
      lines.push(
        `soroban_sentinel_entry_status{${labels}} ${STATUS_CODE[entry.status]}`
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

export interface MetricsServerHandle {
  port: number;
  update: (next: MetricsSnapshot) => void;
  close: () => Promise<void>;
}

export async function startMetricsServer(
  port: number
): Promise<MetricsServerHandle> {
  let snapshot: MetricsSnapshot = {
    lastCycleTimestampMs: null,
    lastCycleSuccess: true,
    keeperBalanceXlm: null,
    keeperRuns: {},
    reports: [],
  };

  const server = http.createServer((req, res) => {
    const url = req.url?.split("?")[0] ?? "/";
    if (url === "/healthz") {
      const healthy = snapshot.lastCycleSuccess;
      res.writeHead(healthy ? 200 : 503, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: healthy ? "ok" : "degraded",
          lastCycleAt: snapshot.lastCycleTimestampMs
            ? new Date(snapshot.lastCycleTimestampMs).toISOString()
            : null,
          trackedContracts: snapshot.reports.length,
        })
      );
      return;
    }

    if (url === "/metrics") {
      res.writeHead(200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      });
      res.end(renderPrometheusMetrics(snapshot));
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found\n");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : port;

  return {
    port: boundPort,
    update(next) {
      snapshot = next;
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
