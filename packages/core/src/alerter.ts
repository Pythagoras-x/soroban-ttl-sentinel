import type {
  AlertDeliveryResult,
  AlertPayload,
  AlertTarget,
  ContractInspectionReport,
} from "./types.js";

const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

export function formatSlackPayload(payload: AlertPayload): Record<string, unknown> {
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

export class AlertDispatcher {
  private readonly cooldownMs: number;
  private readonly lastSent = new Map<string, number>();

  constructor(cooldownMs: number = DEFAULT_COOLDOWN_MS) {
    this.cooldownMs = cooldownMs;
  }

  public async dispatch(
    report: ContractInspectionReport,
    targets: AlertTarget[],
    nowMs: number = Date.now()
  ): Promise<AlertDeliveryResult[]> {
    const affectedEntries = report.entries.filter(
      (e) => e.status !== "healthy"
    );
    if (affectedEntries.length === 0 || targets.length === 0) {
      return [];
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
      const dedupeKey = `${target.type}:${target.url}:${report.contractId}:${report.overallStatus}`;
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
          ? formatSlackPayload(payload)
          : target.type === "discord"
            ? formatDiscordPayload(payload)
            : payload;

      try {
        const res = await fetch(target.url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        this.lastSent.set(dedupeKey, nowMs);
        results.push({
          target,
          sent: res.ok,
          statusCode: res.status,
          error: res.ok ? undefined : `HTTP ${res.status}`,
        });
      } catch (err) {
        results.push({
          target,
          sent: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return results;
  }
}
