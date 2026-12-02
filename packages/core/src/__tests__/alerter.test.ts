import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlertDispatcher,
  formatDiscordPayload,
  formatSlackPayload,
} from "../alerter.js";
import type { AlertPayload, ContractInspectionReport } from "../types.js";

const MOCK_REPORT: ContractInspectionReport = {
  contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  currentLedger: 1_000_000,
  wasmHash: "abc",
  overallStatus: "critical",
  inspectedAt: "2026-12-01T10:00:00.000Z",
  entries: [
    {
      keyLabel: "Contract Instance",
      kind: "instance",
      contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
      ledgerKeyXdr: "AAAA",
      liveUntilLedger: 1_020_000,
      currentLedger: 1_000_000,
      remainingLedgers: 20_000,
      estimatedHours: 27.8,
      estimatedDays: 1.16,
      sizeBytes: 200,
      status: "critical",
    },
  ],
};

describe("alerter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("formats Slack and Discord payloads cleanly", () => {
    const payload: AlertPayload = {
      contractId: MOCK_REPORT.contractId,
      network: "testnet",
      overallStatus: "critical",
      currentLedger: 1_000_000,
      affectedEntries: MOCK_REPORT.entries,
      timestamp: MOCK_REPORT.inspectedAt,
    };

    const slack = formatSlackPayload(payload);
    expect(String(slack.text)).toContain("CRITICAL");

    const discord = formatDiscordPayload(payload) as {
      embeds: Array<{ title: string }>;
    };
    expect(discord.embeds[0].title).toContain("CRITICAL");
  });

  it("deduplicates repeated alerts within cooldown window", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ok", { status: 200 }));

    const dispatcher = new AlertDispatcher(60_000);
    const targets = [{ type: "webhook" as const, url: "https://hooks.test/1" }];

    const first = await dispatcher.dispatch(MOCK_REPORT, targets, 1_000);
    expect(first[0].sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await dispatcher.dispatch(MOCK_REPORT, targets, 30_000);
    expect(second[0].sent).toBe(false);
    expect(second[0].skippedReason).toBe("cooldown_active");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const third = await dispatcher.dispatch(MOCK_REPORT, targets, 70_000);
    expect(third[0].sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not trigger cooldown on HTTP error and sends recovery alert when healthy", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("err", { status: 500 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const dispatcher = new AlertDispatcher(60_000);
    const targets = [{ type: "webhook" as const, url: "https://hooks.test/1" }];

    // Failed delivery should NOT set cooldown
    const failed = await dispatcher.dispatch(MOCK_REPORT, targets, 1_000);
    expect(failed[0].sent).toBe(false);

    // Retry immediately succeeds
    const retried = await dispatcher.dispatch(MOCK_REPORT, targets, 2_000);
    expect(retried[0].sent).toBe(true);

    // State export/import preserves activeAlerts
    const exported = dispatcher.exportState();
    const restored = new AlertDispatcher(60_000);
    restored.importState(exported);

    // Healthy report triggers resolved notification
    const healthyReport: ContractInspectionReport = {
      ...MOCK_REPORT,
      overallStatus: "healthy",
      entries: MOCK_REPORT.entries.map((e) => ({ ...e, status: "healthy" })),
    };
    const resolved = await restored.dispatch(healthyReport, targets, 3_000);
    expect(resolved[0].sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Subsequent healthy report does not re-send
    const noop = await restored.dispatch(healthyReport, targets, 4_000);
    expect(noop).toEqual([]);
  });
});
