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

export interface ExtendEntriesParams {
  ledgerKeysXdr: string[];
  extendToLedgers: number;
  sourcePublicKey: string;
  secretKey?: string;
  dryRun?: boolean;
}

export interface RestoreEntriesParams {
  ledgerKeysXdr: string[];
  sourcePublicKey: string;
  secretKey?: string;
  dryRun?: boolean;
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

  public async extendEntries(
    params: ExtendEntriesParams
  ): Promise<KeeperResult> {
    if (params.ledgerKeysXdr.length === 0) {
      return {
        action: "extend",
        dryRun: Boolean(params.dryRun),
        entryCount: 0,
        status: "noop",
      };
    }

    const keys = params.ledgerKeysXdr.map((b64) =>
      xdr.LedgerKey.fromXDR(b64, "base64")
    );
    const account = await this.server.getAccount(params.sourcePublicKey);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        Operation.extendFootprintTtl({ extendTo: params.extendToLedgers })
      )
      .setSorobanData(buildFootprintData(keys, []))
      .setTimeout(60)
      .build();

    const prepared = await this.server.prepareTransaction(tx);

    if (params.dryRun || !params.secretKey) {
      return {
        action: "extend",
        dryRun: true,
        entryCount: keys.length,
        extendToLedgers: params.extendToLedgers,
        estimatedFeeStroops: prepared.fee,
        unsignedXdr: prepared.toXDR(),
        status: "simulated",
      };
    }

    prepared.sign(Keypair.fromSecret(params.secretKey));
    const sent = await this.server.sendTransaction(prepared);

    return {
      action: "extend",
      dryRun: false,
      entryCount: keys.length,
      extendToLedgers: params.extendToLedgers,
      estimatedFeeStroops: prepared.fee,
      txHash: sent.hash,
      status: "submitted",
    };
  }

  public async restoreEntries(
    params: RestoreEntriesParams
  ): Promise<KeeperResult> {
    if (params.ledgerKeysXdr.length === 0) {
      return {
        action: "restore",
        dryRun: Boolean(params.dryRun),
        entryCount: 0,
        status: "noop",
      };
    }

    const keys = params.ledgerKeysXdr.map((b64) =>
      xdr.LedgerKey.fromXDR(b64, "base64")
    );
    const account = await this.server.getAccount(params.sourcePublicKey);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(Operation.restoreFootprint({}))
      .setSorobanData(buildFootprintData([], keys))
      .setTimeout(60)
      .build();

    const prepared = await this.server.prepareTransaction(tx);

    if (params.dryRun || !params.secretKey) {
      return {
        action: "restore",
        dryRun: true,
        entryCount: keys.length,
        estimatedFeeStroops: prepared.fee,
        unsignedXdr: prepared.toXDR(),
        status: "simulated",
      };
    }

    prepared.sign(Keypair.fromSecret(params.secretKey));
    const sent = await this.server.sendTransaction(prepared);

    return {
      action: "restore",
      dryRun: false,
      entryCount: keys.length,
      estimatedFeeStroops: prepared.fee,
      txHash: sent.hash,
      status: "submitted",
    };
  }
}
