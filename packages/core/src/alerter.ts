import type {
  AlertDeliveryResult,
  AlertPayload,
  AlertTarget,
  ContractInspectionReport,
  OperationalAlertPayload,
} from "./types.js";

const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour
const DEFAULT_TIMEOUT_MS = 10_000;

export interface AlertDispatcherState {
  lastSent: Record<string, number>;
  activeAlerts: string[];
}

export function formatSlackPayload(payload: AlertPayload): Record<string, unknown> {
  if (payload.resolved) {
    return {
      text: `[Soroban TTL Sentinel] RESOLVED for ${payload.contractId} (${payload.network})`,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*Soroban TTL Sentinel — RESOLVED*\nContract: \`${payload.contractId}\`\nNetwork: \`${payload.network}\` · Ledger: \`${payload.currentLedger}\`\nAll tracked entries are now \`HEALTHY\`.`,
          },
        },
      ],
    };
  }

  const lines = payload.affectedEntries.map(
    (e) =>
      `• *${e.keyLabel}* (${e.kind}): \`${e.status.toUpperCase()}\` — ${
        e.remainingLedgers !== null
          ? `${e.remainingLedgers.toLocaleString()} ledgers (~${e.estimatedDays}d)`
          : "ARCHIVED"
      }`
  );

  return {
    text: `[Soroban TTL Sentinel] ${payload.overallStatus.toUpperCase()} alert for ${payload.contractId} (${payload.network})`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Soroban TTL Sentinel — ${payload.overallStatus.toUpperCase()}*\nContract: \`${payload.contractId}\`\nNetwork: \`${payload.network}\` · Ledger: \`${payload.currentLedger}\`\n\n${lines.join("\n")}`,
        },
      },
    ],
  };
}

export function formatDiscordPayload(
  payload: AlertPayload
): Record<string, unknown> {
  if (payload.resolved) {
    return {
      embeds: [
        {
          title: "Soroban TTL Sentinel — RESOLVED",
          description: `Contract \`${payload.contractId}\` on **${payload.network}** (ledger \`${payload.currentLedger}\`) is back to **HEALTHY**.`,
          color: 0x10b981,
          timestamp: payload.timestamp,
        },
      ],
    };
  }

  const color =
    payload.overallStatus === "archived"
      ? 0xef4444
      : payload.overallStatus === "critical"
        ? 0xf97316
        : 0xeab308;

  return {
    embeds: [
      {
        title: `Soroban TTL Sentinel — ${payload.overallStatus.toUpperCase()}`,
        description: `Contract \`${payload.contractId}\` on **${payload.network}** (ledger \`${payload.currentLedger}\`)`,
        color,
        fields: payload.affectedEntries.map((e) => ({
          name: `${e.keyLabel} (${e.kind})`,
          value:
            e.remainingLedgers !== null
              ? `${e.status.toUpperCase()} · ${e.remainingLedgers.toLocaleString()} ledgers (~${e.estimatedDays}d)`
              : "ARCHIVED",
          inline: false,
        })),
        timestamp: payload.timestamp,
      },
    ],
  };
}

function formatOperationalSlackPayload(
  payload: OperationalAlertPayload
): Record<string, unknown> {
  const contractLine = payload.contractId
    ? `\nContract: \`${payload.contractId}\``
    : "";
  return {
    text: `[Soroban TTL Sentinel] ${payload.severity.toUpperCase()} — ${payload.title}`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Soroban TTL Sentinel — ${payload.title}*\nSeverity: \`${payload.severity.toUpperCase()}\` · Network: \`${payload.network}\`${contractLine}\n${payload.message}`,
        },
      },
    ],
  };
}

function formatOperationalDiscordPayload(
  payload: OperationalAlertPayload
): Record<string, unknown> {
  return {
    embeds: [
      {
        title: `Soroban TTL Sentinel — ${payload.title}`,
        description: `${payload.message}${
          payload.contractId ? `\nContract: \`${payload.contractId}\`` : ""
        }`,
        color: payload.severity === "critical" ? 0xef4444 : 0xf97316,
        timestamp: payload.timestamp,
      },
    ],
  };
}

export class AlertDispatcher {
  private readonly cooldownMs: number;
  private readonly timeoutMs: number;
  private readonly lastSent = new Map<string, number>();
  private readonly activeAlerts = new Set<string>();

  constructor(
    cooldownMs: number = DEFAULT_COOLDOWN_MS,
    timeoutMs: number = DEFAULT_TIMEOUT_MS
  ) {
    this.cooldownMs = cooldownMs;
    this.timeoutMs = timeoutMs;
  }

  public exportState(): AlertDispatcherState {
    return {
      lastSent: Object.fromEntries(this.lastSent.entries()),
      activeAlerts: Array.from(this.activeAlerts),
    };
  }

  public importState(state: Partial<AlertDispatcherState>): void {
    this.lastSent.clear();
    this.activeAlerts.clear();
    for (const [key, ts] of Object.entries(state.lastSent ?? {})) {
      if (typeof ts === "number" && Number.isFinite(ts)) {
        this.lastSent.set(key, ts);
      }
    }
    for (const key of state.activeAlerts ?? []) {
      if (typeof key === "string") {
        this.activeAlerts.add(key);
      }
    }
  }

  private async postJson(
    target: AlertTarget,
    body: unknown
  ): Promise<AlertDeliveryResult> {
    try {
      const res = await fetch(target.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return {
        target,
        sent: res.ok,
        statusCode: res.status,
        error: res.ok ? undefined : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        target,
        sent: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async postPayload(
    target: AlertTarget,
    payload: AlertPayload
  ): Promise<AlertDeliveryResult> {
    const body =
      target.type === "slack"
        ? formatSlackPayload(payload)
        : target.type === "discord"
          ? formatDiscordPayload(payload)
          : payload;
    return this.postJson(target, body);
  }

  public async dispatchOperationalAlert(
    payload: OperationalAlertPayload,
    targets: AlertTarget[],
    nowMs: number = Date.now()
  ): Promise<AlertDeliveryResult[]> {
    if (targets.length === 0) {
      return [];
    }

    const results: AlertDeliveryResult[] = [];
    for (const target of targets) {
      const dedupeKey = `op:${target.type}:${target.url}:${payload.network}:${payload.title}:${payload.contractId ?? ""}`;
      const prev = this.lastSent.get(dedupeKey);
      if (prev !== undefined && nowMs - prev < this.cooldownMs) {
        results.push({
          target,
          sent: false,
          skippedReason: "cooldown_active",
        });
        continue;
      }

      const body =
        target.type === "slack"
          ? formatOperationalSlackPayload(payload)
          : target.type === "discord"
            ? formatOperationalDiscordPayload(payload)
            : payload;
      const result = await this.postJson(target, body);
      if (result.sent) {
        this.lastSent.set(dedupeKey, nowMs);
      }
      results.push(result);
    }
    return results;
  }

  public async dispatch(
    report: ContractInspectionReport,
    targets: AlertTarget[],
    nowMs: number = Date.now()
  ): Promise<AlertDeliveryResult[]> {
    if (targets.length === 0) {
      return [];
    }

    const contractKey = `${report.network}:${report.contractId}`;
    const affectedEntries = report.entries.filter(
      (e) => e.status !== "healthy"
    );

    if (affectedEntries.length === 0) {
      if (!this.activeAlerts.has(contractKey)) {
        return [];
      }
      const recoveryPayload: AlertPayload = {
        contractId: report.contractId,
        network: report.network,
        overallStatus: "healthy",
        currentLedger: report.currentLedger,
        affectedEntries: [],
        timestamp: report.inspectedAt,
        resolved: true,
      };
      const recoveryResults: AlertDeliveryResult[] = [];
      for (const target of targets) {
        recoveryResults.push(await this.postPayload(target, recoveryPayload));
      }
      if (recoveryResults.every((r) => r.sent)) {
        this.activeAlerts.delete(contractKey);
        const marker = `:${report.network}:${report.contractId}:`;
        for (const key of Array.from(this.lastSent.keys())) {
          if (key.includes(marker)) {
            this.lastSent.delete(key);
          }
        }
      }
      return recoveryResults;
    }

    const payload: AlertPayload = {
      contractId: report.contractId,
      network: report.network,
      overallStatus: report.overallStatus,
      currentLedger: report.currentLedger,
      affectedEntries,
      timestamp: report.inspectedAt,
    };

    const results: AlertDeliveryResult[] = [];

    for (const target of targets) {
      const dedupeKey = `${target.type}:${target.url}:${report.network}:${report.contractId}:${report.overallStatus}`;
      const prev = this.lastSent.get(dedupeKey);
      if (prev !== undefined && nowMs - prev < this.cooldownMs) {
        results.push({
          target,
          sent: false,
          skippedReason: "cooldown_active",
        });
        continue;
      }

      const result = await this.postPayload(target, payload);
      if (result.sent) {
        this.lastSent.set(dedupeKey, nowMs);
        this.activeAlerts.add(contractKey);
      }
      results.push(result);
    }

    return results;
  }
}
