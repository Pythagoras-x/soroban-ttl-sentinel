import {
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { DEFAULT_RPC_URLS } from "./rpc-inspector.js";
import type { KeeperResult, NetworkPreset } from "./types.js";

const PASSPHRASES: Record<NetworkPreset, string> = {
  testnet: Networks.TESTNET,
  mainnet: Networks.PUBLIC,
};

const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_POLL_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;

export interface ExtendEntriesParams {
  ledgerKeysXdr: string[];
  extendToLedgers: number;
  sourcePublicKey: string;
  secretKey?: string;
  dryRun?: boolean;
  maxFeeStroops?: number;
  batchSize?: number;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
}

export interface RestoreEntriesParams {
  ledgerKeysXdr: string[];
  sourcePublicKey: string;
  secretKey?: string;
  dryRun?: boolean;
  maxFeeStroops?: number;
  batchSize?: number;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
}

function buildFootprintData(
  readOnly: xdr.LedgerKey[],
  readWrite: xdr.LedgerKey[]
): xdr.SorobanTransactionData {
  return new xdr.SorobanTransactionData({
    ext: xdr.ExtensionPoint.v0(),
    resources: new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({
        readOnly,
        readWrite,
      }),
      instructions: 0,
      diskReadBytes: 0,
      writeBytes: 0,
    }),
    resourceFee: xdr.Int64.fromString("0"),
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SorobanTtlKeeper {
  public readonly network: NetworkPreset;
  public readonly rpcUrl: string;
  public readonly networkPassphrase: string;
  public readonly server: rpc.Server;

  constructor(network: NetworkPreset = "testnet", rpcUrl?: string) {
    this.network = network;
    this.rpcUrl = rpcUrl ?? DEFAULT_RPC_URLS[network];
    this.networkPassphrase = PASSPHRASES[network];
    this.server = new rpc.Server(this.rpcUrl);
  }

  private async waitForConfirmation(
    txHash: string,
    pollTimeoutMs: number,
    pollIntervalMs: number
  ): Promise<
    | { status: "confirmed"; ledger: number }
    | { status: "failed"; error: string }
    | { status: "timeout"; error: string }
  > {
    const deadline = Date.now() + pollTimeoutMs;
    while (Date.now() < deadline) {
      const res = await this.server.getTransaction(txHash);
      if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { status: "confirmed", ledger: res.ledger };
      }
      if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
        return {
          status: "failed",
          error: `Transaction ${txHash} failed on ledger ${res.ledger}`,
        };
      }
      await sleep(pollIntervalMs);
    }
    return {
      status: "timeout",
      error: `Timed out waiting for transaction ${txHash} confirmation after ${pollTimeoutMs}ms`,
    };
  }

  private async executeBatched(params: {
    action: "extend" | "restore";
    ledgerKeysXdr: string[];
    extendToLedgers?: number;
    sourcePublicKey: string;
    secretKey?: string;
    dryRun?: boolean;
    maxFeeStroops?: number;
    batchSize?: number;
    pollTimeoutMs?: number;
    pollIntervalMs?: number;
  }): Promise<KeeperResult> {
    if (params.ledgerKeysXdr.length === 0) {
      return {
        action: params.action,
        dryRun: Boolean(params.dryRun),
        entryCount: 0,
        status: "noop",
      };
    }

    const batchSize = Math.max(1, params.batchSize ?? DEFAULT_BATCH_SIZE);
    const pollTimeoutMs = params.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
    const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const isDryRun = Boolean(params.dryRun) || !params.secretKey;

    const allKeys = params.ledgerKeysXdr.map((b64) =>
      xdr.LedgerKey.fromXDR(b64, "base64")
    );

    const batches: xdr.LedgerKey[][] = [];
    for (let i = 0; i < allKeys.length; i += batchSize) {
      batches.push(allKeys.slice(i, i + batchSize));
    }

    let totalFeeStroops = 0n;
    const unsignedXdrs: string[] = [];
    const txHashes: string[] = [];
    let lastLedger: number | undefined;

    for (const batch of batches) {
      const account = await this.server.getAccount(params.sourcePublicKey);
      const operation =
        params.action === "extend"
          ? Operation.extendFootprintTtl({
              extendTo: params.extendToLedgers ?? 518_400,
            })
          : Operation.restoreFootprint({});
      const footprint =
        params.action === "extend"
          ? buildFootprintData(batch, [])
          : buildFootprintData([], batch);

      const tx = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(operation)
        .setSorobanData(footprint)
        .setTimeout(60)
        .build();

      const prepared = await this.server.prepareTransaction(tx);
      const batchFee = BigInt(prepared.fee);
      totalFeeStroops += batchFee;

      if (
        params.maxFeeStroops !== undefined &&
        batchFee > BigInt(params.maxFeeStroops)
      ) {
        throw new Error(
          `Prepared fee (${batchFee.toString()} stroops) exceeds maxFeeStroops (${params.maxFeeStroops})`
        );
      }

      if (isDryRun) {
        unsignedXdrs.push(prepared.toXDR());
        continue;
      }

      prepared.sign(Keypair.fromSecret(params.secretKey!));
      const sent = await this.server.sendTransaction(prepared);

      if (sent.status === "ERROR") {
        return {
          action: params.action,
          dryRun: false,
          entryCount: allKeys.length,
          extendToLedgers: params.extendToLedgers,
          estimatedFeeStroops: totalFeeStroops.toString(),
          txHash: sent.hash,
          txHashes: txHashes.length > 0 ? txHashes : undefined,
          batchCount: batches.length,
          error: `sendTransaction returned ERROR for batch (${sent.hash})`,
          status: "failed",
        };
      }

      txHashes.push(sent.hash);
      const confirmation = await this.waitForConfirmation(
        sent.hash,
        pollTimeoutMs,
        pollIntervalMs
      );
      if (confirmation.status !== "confirmed") {
        return {
          action: params.action,
          dryRun: false,
          entryCount: allKeys.length,
          extendToLedgers: params.extendToLedgers,
          estimatedFeeStroops: totalFeeStroops.toString(),
          txHash: sent.hash,
          txHashes,
          batchCount: batches.length,
          error: confirmation.error,
          status: confirmation.status,
        };
      }
      lastLedger = confirmation.ledger;
    }

    if (isDryRun) {
      return {
        action: params.action,
        dryRun: true,
        entryCount: allKeys.length,
        extendToLedgers: params.extendToLedgers,
        estimatedFeeStroops: totalFeeStroops.toString(),
        unsignedXdr: unsignedXdrs[0],
        unsignedXdrs,
        batchCount: batches.length,
        status: "simulated",
      };
    }

    return {
      action: params.action,
      dryRun: false,
      entryCount: allKeys.length,
      extendToLedgers: params.extendToLedgers,
      estimatedFeeStroops: totalFeeStroops.toString(),
      txHash: txHashes[txHashes.length - 1],
      txHashes,
      batchCount: batches.length,
      ledger: lastLedger,
      status: "confirmed",
    };
  }

  public async extendEntries(
    params: ExtendEntriesParams
  ): Promise<KeeperResult> {
    return this.executeBatched({
      action: "extend",
      ...params,
    });
  }

  public async restoreEntries(
    params: RestoreEntriesParams
  ): Promise<KeeperResult> {
    return this.executeBatched({
      action: "restore",
      ...params,
    });
  }
}
