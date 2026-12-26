/**
 * H5 boundary check against a local Aztec network.
 *
 * Deploys OnWallz, then uses the node debug API to place the chain on the last
 * slot before UTC midnight. A write anchored to that block must be rejected
 * when it would land in the next slot (after midnight), because the contract
 * capped its expiration at the end of the anchor UTC day.
 *
 * Requires `aztec start --local-network`.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node";
import { createAztecNodeDebugClient } from "@aztec-labs/stdlib/interfaces/client";
import { EmbeddedWallet } from "@aztec-labs/wallets/embedded";
import { Contract } from "@aztec-labs/aztec.js/contracts";
import { loadContractArtifact } from "@aztec-labs/stdlib/abi";
import { Fq, Fr } from "@aztec-labs/aztec.js/fields";
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon";

const here = fileURLToPath(new URL(".", import.meta.url));
const frontend = resolve(here, "..");
const repo = resolve(frontend, "..");
const NODE_URL = process.env.NODE_URL ?? "http://localhost:8080";

const INITIAL_ACCOUNTS = [
  {
    secret: "0x2153536ff6628eee01cf4024889ff977a18d9fa61d0e414422f7681cf085c281",
    signingKey: "0x0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
  },
  {
    secret: "0x0aebd1b4be76efa44f5ee655c20bf9ea60f7ae44b9a7fd1fd9f189c7a0b0cdae",
    signingKey: "0x202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e",
  },
  {
    secret: "0x0f6addf0da06c33293df974a565b03d1ab096090d907d98055a8b7f4954e120c",
    signingKey: "0x404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e",
  },
];

function textField(value) {
  const bytes = [...new TextEncoder().encode(value)];
  return Fr.fromString("0x" + bytes.map((b) => b.toString(16).padStart(2, "0")).join(""));
}

const node = createAztecNodeClient(NODE_URL);
const debug = createAztecNodeDebugClient(NODE_URL);
const wallet = await EmbeddedWallet.create(node);
const accounts = [];
for (const data of INITIAL_ACCOUNTS) {
  const account = await wallet.createSchnorrInitializerlessAccount(
    Fr.fromString(data.secret),
    Fr.ZERO,
    Fq.fromString(data.signingKey),
  );
  accounts.push(account.address);
}
const [deployer, alice, bob] = accounts;

const onwallzArtifact = loadContractArtifact(
  JSON.parse(readFileSync(join(repo, "target", "onwallz_contract-OnWallz.json"), "utf8")),
);
const fogArtifact = loadContractArtifact(
  JSON.parse(readFileSync(join(repo, "target", "fog_mock-FogMock.json"), "utf8")),
);
const fogDeploy = await Contract.deploy(wallet, fogArtifact, []).send({ from: deployer });
const fogAddress = fogDeploy.contract?.address ?? fogDeploy.instance?.address;
const onwallzDeploy = await Contract.deploy(wallet, onwallzArtifact, [fogAddress]).send({
  from: deployer,
});
const onwallzAddress =
  onwallzDeploy.contract?.address ?? onwallzDeploy.instance?.address;
const contract = Contract.at(onwallzAddress, onwallzArtifact, wallet);

const aliceName = textField("alice");
const bobName = textField("bob");
await contract.methods.create(aliceName, 5).send({ from: alice });
await contract.methods.create(bobName, 3).send({ from: bob });
const aliceWall = await poseidon2Hash([aliceName, new Fr(5), new Fr(0x57414c4c)]);

const currentBlock = await node.getBlock(await node.getBlockNumber());
const currentTs = Number(currentBlock.header.globalVariables.timestamp);
const targetDay = Math.floor(currentTs / 86400) + 2;
const dayEnd = (targetDay + 1) * 86400;
const slotPhase = currentTs % 72;
const lastBeforeMidnight = dayEnd - (slotPhase === 0 ? 72 : 72 - slotPhase);

// `warpL2TimeAtLeastTo` targets the slot boundary after the given timestamp.
await debug.warpL2TimeAtLeastTo(lastBeforeMidnight - 72);
const warpedBlock = await node.getBlock(await node.getBlockNumber());
const warpedTs = Number(warpedBlock.header.globalVariables.timestamp);
if (warpedTs !== lastBeforeMidnight) {
  throw new Error(
    `could not place chain on last pre-midnight slot: wanted ${lastBeforeMidnight}, got ${warpedTs}`,
  );
}
console.log(
  `anchor slot ${warpedTs} is the last UTC slot of day ${targetDay}; next slot passes midnight`,
);

const noteCount = async () => {
  const result = await contract.methods.notes(aliceWall).simulate({ from: bob });
  return BigInt(result.result.toString());
};
const before = await noteCount();
let rejected = false;
let rejection = "";
try {
  await contract.methods.write_short(textField("late"), 4, new Fr(909), aliceName, 5).send({ from: bob });
} catch (err) {
  rejected = true;
  rejection = err instanceof Error ? err.message : String(err);
}
if (!rejected) {
  throw new Error("H5 FAILED: write landed after the anchor UTC day instead of expiring");
}
const after = await noteCount();
if (after !== before) {
  throw new Error(`H5 FAILED: note count changed from ${before} to ${after} after rejected write`);
}
console.log(`H5 passed: write rejected after midnight (${rejection.split("\n")[0]}); note count remains ${after}`);
await wallet.stop();
