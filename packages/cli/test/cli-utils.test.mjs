import test from "node:test";
import assert from "node:assert/strict";
import { parseFlags, validateConfig } from "../dist/cli-utils.js";

test("parseFlags handles boolean flags before positional args and --key=value", () => {
  const res = parseFlags([
    "--dry-run",
    "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
    "--network=mainnet",
    "--extend-to",
    "100000",
  ]);
  assert.deepEqual(res.positional, [
    "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
  ]);
  assert.equal(res.flags["dry-run"], true);
  assert.equal(res.flags.network, "mainnet");
  assert.equal(res.flags["extend-to"], "100000");
});

test("validateConfig accepts valid config and rejects invalid thresholds", () => {
  const valid = validateConfig({
    network: "testnet",
    warningLedgers: 120960,
    criticalLedgers: 34560,
    alertTargets: [{ type: "slack", url: "https://hooks.slack.com/test" }],
    keeper: {
      enabled: true,
      sourcePublicKey: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      extendToLedgers: 518400,
    },
    contracts: [
      {
        contractId: "CCBW65LH6QB6N5ORT2WSMQZ2XUU7ZFGUJTPRYIJLB77UBZCKABRMUCPI",
      },
    ],
  });
  assert.equal(valid.network, "testnet");

  assert.throws(
    () =>
      validateConfig({
        network: "testnet",
        warningLedgers: 100,
        criticalLedgers: 200,
        alertTargets: [],
        contracts: [{ contractId: "C123" }],
      }),
    /warningLedgers > criticalLedgers/
  );
});
