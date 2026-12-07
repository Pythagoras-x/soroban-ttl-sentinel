import { afterEach, describe, expect, it, vi } from "vitest";
import { Account, Keypair, rpc } from "@stellar/stellar-sdk";
import { SorobanTtlKeeper } from "../keeper.js";
import { buildInstanceLedgerKey } from "../rpc-inspector.js";

const SOURCE_KP = Keypair.random();
const SAMPLE_CONTRACT =
  "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI";
const SAMPLE_KEY_XDR = buildInstanceLedgerKey(SAMPLE_CONTRACT).toXDR("base64");

function makeMockPreparedTx(fee = "1500") {
  return {
    fee,
    sign: vi.fn(),
    toXDR: () => "AAAA_UNSIGNED_XDR",
  };
}

describe("SorobanTtlKeeper", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns noop when ledgerKeysXdr is empty", async () => {
    const keeper = new SorobanTtlKeeper("testnet");
    const res = await keeper.extendEntries({
      ledgerKeysXdr: [],
      extendToLedgers: 518_400,
      sourcePublicKey: SOURCE_KP.publicKey(),
    });
    expect(res.status).toBe("noop");
    expect(res.entryCount).toBe(0);
  });

  it("simulates extendEntries in dryRun mode without submitting", async () => {
    const keeper = new SorobanTtlKeeper("testnet");
    vi.spyOn(keeper.server, "getAccount").mockResolvedValue(
      new Account(SOURCE_KP.publicKey(), "100")
    );
    vi.spyOn(keeper.server, "prepareTransaction").mockResolvedValue(
      makeMockPreparedTx("2500") as never
    );
    const sendSpy = vi.spyOn(keeper.server, "sendTransaction");

    const res = await keeper.extendEntries({
      ledgerKeysXdr: [SAMPLE_KEY_XDR],
      extendToLedgers: 518_400,
      sourcePublicKey: SOURCE_KP.publicKey(),
      dryRun: true,
    });

    expect(res.status).toBe("simulated");
    expect(res.dryRun).toBe(true);
    expect(res.estimatedFeeStroops).toBe("2500");
    expect(res.unsignedXdr).toBe("AAAA_UNSIGNED_XDR");
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("throws when prepared fee exceeds maxFeeStroops", async () => {
    const keeper = new SorobanTtlKeeper("testnet");
    vi.spyOn(keeper.server, "getAccount").mockResolvedValue(
      new Account(SOURCE_KP.publicKey(), "100")
    );
    vi.spyOn(keeper.server, "prepareTransaction").mockResolvedValue(
      makeMockPreparedTx("50000") as never
    );

    await expect(
      keeper.extendEntries({
        ledgerKeysXdr: [SAMPLE_KEY_XDR],
        extendToLedgers: 518_400,
        sourcePublicKey: SOURCE_KP.publicKey(),
        dryRun: true,
        maxFeeStroops: 10_000,
      })
    ).rejects.toThrow("exceeds maxFeeStroops");
  });

  it("batches keys, polls getTransaction, and confirms", async () => {
    const keeper = new SorobanTtlKeeper("testnet");
    vi.spyOn(keeper.server, "getAccount").mockResolvedValue(
      new Account(SOURCE_KP.publicKey(), "100")
    );
    vi.spyOn(keeper.server, "prepareTransaction").mockResolvedValue(
      makeMockPreparedTx("1200") as never
    );
    const sendSpy = vi
      .spyOn(keeper.server, "sendTransaction")
      .mockResolvedValueOnce({ status: "PENDING", hash: "hash1", latestLedger: 1 } as never)
      .mockResolvedValueOnce({ status: "PENDING", hash: "hash2", latestLedger: 2 } as never);

    const getTxSpy = vi
      .spyOn(keeper.server, "getTransaction")
      .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.NOT_FOUND } as never)
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
        ledger: 123,
      } as never)
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
        ledger: 124,
      } as never);

    const res = await keeper.extendEntries({
      ledgerKeysXdr: [SAMPLE_KEY_XDR, SAMPLE_KEY_XDR, SAMPLE_KEY_XDR],
      extendToLedgers: 518_400,
      sourcePublicKey: SOURCE_KP.publicKey(),
      secretKey: SOURCE_KP.secret(),
      batchSize: 2,
      pollIntervalMs: 1,
      pollTimeoutMs: 500,
    });

    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(getTxSpy).toHaveBeenCalledTimes(3);
    expect(res.status).toBe("confirmed");
    expect(res.batchCount).toBe(2);
    expect(res.txHashes).toEqual(["hash1", "hash2"]);
    expect(res.ledger).toBe(124);
    expect(res.estimatedFeeStroops).toBe("2400");
  });

  it("returns failed when sendTransaction returns ERROR", async () => {
    const keeper = new SorobanTtlKeeper("testnet");
    vi.spyOn(keeper.server, "getAccount").mockResolvedValue(
      new Account(SOURCE_KP.publicKey(), "100")
    );
    vi.spyOn(keeper.server, "prepareTransaction").mockResolvedValue(
      makeMockPreparedTx("1200") as never
    );
    vi.spyOn(keeper.server, "sendTransaction").mockResolvedValue({
      status: "ERROR",
      hash: "errhash",
      latestLedger: 1,
    } as never);

    const res = await keeper.restoreEntries({
      ledgerKeysXdr: [SAMPLE_KEY_XDR],
      sourcePublicKey: SOURCE_KP.publicKey(),
      secretKey: SOURCE_KP.secret(),
    });

    expect(res.action).toBe("restore");
    expect(res.status).toBe("failed");
    expect(res.txHash).toBe("errhash");
  });

  it("retries TRY_AGAIN_LATER and fails fast if still TRY_AGAIN_LATER", async () => {
    const keeper = new SorobanTtlKeeper("testnet");
    vi.spyOn(keeper.server, "getAccount").mockResolvedValue(
      new Account(SOURCE_KP.publicKey(), "100")
    );
    vi.spyOn(keeper.server, "prepareTransaction").mockResolvedValue(
      makeMockPreparedTx("1200") as never
    );
    const sendSpy = vi.spyOn(keeper.server, "sendTransaction").mockResolvedValue({
      status: "TRY_AGAIN_LATER",
      hash: "tryhash",
      latestLedger: 1,
    } as never);
    const getTxSpy = vi.spyOn(keeper.server, "getTransaction");

    const res = await keeper.extendEntries({
      ledgerKeysXdr: [SAMPLE_KEY_XDR],
      extendToLedgers: 518_400,
      sourcePublicKey: SOURCE_KP.publicKey(),
      secretKey: SOURCE_KP.secret(),
      pollIntervalMs: 1,
    });

    expect(sendSpy).toHaveBeenCalledTimes(3);
    expect(getTxSpy).not.toHaveBeenCalled();
    expect(res.status).toBe("failed");
    expect(res.error).toContain("TRY_AGAIN_LATER");
  });

  it("continues to confirmation on DUPLICATE and supports custom networkPassphrase", async () => {
    const customPassphrase = "Standalone Network ; February 2017";
    const keeper = new SorobanTtlKeeper("testnet", "http://localhost:8000/rpc", {
      networkPassphrase: customPassphrase,
    });
    expect(keeper.networkPassphrase).toBe(customPassphrase);

    vi.spyOn(keeper.server, "getAccount").mockResolvedValue(
      new Account(SOURCE_KP.publicKey(), "100")
    );
    vi.spyOn(keeper.server, "prepareTransaction").mockResolvedValue(
      makeMockPreparedTx("1200") as never
    );
    vi.spyOn(keeper.server, "sendTransaction").mockResolvedValue({
      status: "DUPLICATE",
      hash: "duphash",
      latestLedger: 1,
    } as never);
    vi.spyOn(keeper.server, "getTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
      ledger: 456,
    } as never);

    const res = await keeper.extendEntries({
      ledgerKeysXdr: [SAMPLE_KEY_XDR],
      extendToLedgers: 518_400,
      sourcePublicKey: SOURCE_KP.publicKey(),
      secretKey: SOURCE_KP.secret(),
      pollIntervalMs: 1,
    });

    expect(res.status).toBe("confirmed");
    expect(res.ledger).toBe(456);
  });

  it("skips invalid keys during restore when skipInvalidKeys is true", async () => {
    const keeper = new SorobanTtlKeeper("testnet");
    vi.spyOn(keeper.server, "getAccount").mockResolvedValue(
      new Account(SOURCE_KP.publicKey(), "100")
    );
    const otherContractKey = buildInstanceLedgerKey(
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
    ).toXDR("base64");

    vi.spyOn(keeper.server, "prepareTransaction")
      .mockRejectedValueOnce(new Error("Entry does not exist"))
      .mockResolvedValueOnce(makeMockPreparedTx("1000") as never)
      .mockRejectedValueOnce(new Error("Entry does not exist"))
      .mockResolvedValueOnce(makeMockPreparedTx("1000") as never);

    const res = await keeper.restoreEntries({
      ledgerKeysXdr: [SAMPLE_KEY_XDR, otherContractKey],
      sourcePublicKey: SOURCE_KP.publicKey(),
      dryRun: true,
      skipInvalidKeys: true,
    });

    expect(res.status).toBe("simulated");
    expect(res.entryCount).toBe(1);
    expect(res.skippedKeys).toEqual([otherContractKey]);
  });
});
