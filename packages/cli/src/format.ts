import type {
  ContractInspectionReport,
  ContractRentForecast,
  HealthStatus,
} from "@soroban-sentinel/core";

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
};

function colorStatus(status: HealthStatus): string {
  const upper = status.toUpperCase();
  switch (status) {
    case "healthy":
      return `${ANSI.green}${upper}${ANSI.reset}`;
    case "warning":
      return `${ANSI.yellow}${upper}${ANSI.reset}`;
    case "critical":
    case "archived":
      return `${ANSI.red}${upper}${ANSI.reset}`;
  }
}

export function formatInspectionReport(report: ContractInspectionReport): string {
  const lines: string[] = [];
  lines.push("");
  lines.push(
    `${ANSI.bold}${ANSI.cyan}Soroban TTL Sentinel${ANSI.reset} — Contract Inspection`
  );
  lines.push(
    `Contract: ${ANSI.bold}${report.contractId}${ANSI.reset}  Network: ${report.network}  Ledger: ${report.currentLedger.toLocaleString()}`
  );
  if (report.wasmHash) {
    lines.push(`WASM Hash: ${ANSI.dim}${report.wasmHash}${ANSI.reset}`);
  }
  lines.push(`Overall Status: ${colorStatus(report.overallStatus)}`);
  lines.push("");

  const header = [
    "Entry".padEnd(28),
    "Kind".padEnd(11),
    "Live Until".padEnd(12),
    "Remaining".padEnd(14),
    "Est. Days".padEnd(10),
    "Bytes".padEnd(8),
    "Status",
  ].join("  ");
  lines.push(`${ANSI.bold}${header}${ANSI.reset}`);
  lines.push("-".repeat(98));

  for (const e of report.entries) {
    const label =
      e.keyLabel.length > 27 ? `${e.keyLabel.slice(0, 24)}...` : e.keyLabel;
    const live = e.liveUntilLedger !== null ? String(e.liveUntilLedger) : "—";
    const rem =
      e.remainingLedgers !== null ? e.remainingLedgers.toLocaleString() : "0";
    const days = e.estimatedDays !== null ? `${e.estimatedDays}d` : "0d";

    lines.push(
      [
        label.padEnd(28),
        e.kind.padEnd(11),
        live.padEnd(12),
        rem.padEnd(14),
        days.padEnd(10),
        String(e.sizeBytes).padEnd(8),
        colorStatus(e.status),
      ].join("  ")
    );
  }

  lines.push("");
  return lines.join("\n");
}

export function formatRentForecast(forecast: ContractRentForecast): string {
  const lines: string[] = [];
  lines.push(
    `${ANSI.bold}${ANSI.cyan}State-Rent Cost Forecast${ANSI.reset} (${forecast.totalBytes.toLocaleString()} bytes tracked)`
  );
  lines.push("-".repeat(64));
  for (const h of forecast.horizons) {
    lines.push(
      `  ${String(h.days).padStart(3)} days (${h.ledgers
        .toLocaleString()
        .padStart(9)} ledgers):  ${ANSI.bold}${h.xlm.toFixed(6)} XLM${ANSI.reset} (${h.stroops.toString()} stroops)`
    );
  }
  lines.push("");
  return lines.join("\n");
}
