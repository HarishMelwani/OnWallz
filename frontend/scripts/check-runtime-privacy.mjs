/**
 * Runtime privacy check (T2, second layer).
 *
 * Runs against a local Aztec network: deploys the compiled OnWallz contract,
 * has Bob write to Alice's wall and Alice reply, then inspects the mined
 * transaction's public logs and public call calldata. Any field equal to a
 * participant's Aztec address is a leak.
 *
 * Usage: aztec start --local-network  (in another terminal), then
 *        npm run check:privacy:runtime
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAztecNodeClient, waitForNode } from "@aztec-labs/aztec.js/node";
import { EmbeddedWallet } from "@aztec-labs/wallets/embedded";
import { Contract } from "@aztec-labs/aztec.js/contracts";
import { loadContractArtifact } from "@aztec-labs/stdlib/abi";
import { AztecAddress } from "@aztec-labs/aztec.js/addresses";
import { Fq, Fr } from "@aztec-labs/aztec.js/fields";
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon";

const here = fileURLToPath(new URL(".", import.meta.url));
const frontend = resolve(here, "..");
const repo = resolve(frontend, "..");
const NODE_URL = process.env.NODE_URL ?? "http://localhost:8080";
const DOMAIN_WALL = 0x57414c4c;

function textField(value) {
  const bytes = [...new TextEncoder().encode(value)];
  if (bytes.length > 31) throw new Error(`text too long for test field: ${value}`);
  return Fr.fromString("0x" + bytes.map((b) => b.toString(16).padStart(2, "0")).join(""));
}

const DOMAIN_FOG_LABEL = 0x414e535f4c4142454c5f5631n;
const DOMAIN_FOG_NODE = 0x414e535f4e4f44455f5631n;

function fogLabelField(label) {
  const bytes = [...new TextEncoder().encode(label)];
  let hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
  hex += "00".repeat(31 - bytes.length);
  return Fr.fromString("0x" + hex);
}

async function fogNodeFor(label) {
  const labelKey = await poseidon2Hash([
    new Fr(DOMAIN_FOG_LABEL),
    new Fr(label.length),
    fogLabelField(label),
  ]);
  return poseidon2Hash([new Fr(DOMAIN_FOG_NODE), new Fr(0), labelKey]);
}

function expectAddressAbsent(values, forbidden, label) {
  const target = forbidden.toField();
  for (const [i, value] of values.entries()) {
    if (value.equals(target)) {
      throw new Error(`${label}: field[${i}] equals the forbidden address ${forbidden}`);
    }
  }
}

function checkTx(kind, txHash, onwallzAddress, forbidden, expectAddress = null) {
  return (async () => {
    const receipt = await node.getTxReceipt(txHash, { includeTxEffect: true });
    if (!receipt.txEffect) throw new Error(`${kind}: receipt has no txEffect`);
    const onwallzLogs = receipt.txEffect.publicLogs.filter((log) =>
      log.contractAddress.equals(onwallzAddress),
    );
    if (onwallzLogs.length === 0) throw new Error(`${kind}: no OnWallz public logs found`);

    for (const [i, log] of onwallzLogs.entries()) {
      expectAddressAbsent(log.fields, forbidden, `${kind} public log ${i}`);
    }

    const tx = await node.getTxByHash(txHash);
    if (!tx) throw new Error(`${kind}: node did not return the transaction`);
    const calls = tx
      .getPublicCallRequestsWithCalldata()
      .filter((call) => call.request.contractAddress.equals(onwallzAddress));
    if (calls.length === 0) throw new Error(`${kind}: no OnWallz public call found`);
    for (const [i, call] of calls.entries()) {
      expectAddressAbsent(call.args, forbidden, `${kind} public call ${i}`);
      if (call.request.msgSender.equals(forbidden)) {
        throw new Error(`${kind}: public call ${i} msgSender is the forbidden address`);
      }
    }
    if (expectAddress) {
      const expected = expectAddress.toField();
      const present = onwallzLogs.some((log) => log.fields.some((f) => f.equals(expected)));
      if (!present) throw new Error(`${kind}: expected intentional address was not found in public logs`);
    }
    console.log(
      `${kind}: ${onwallzLogs.length} public log(s), ${calls.length} public call(s), author absent`,
    );
  })();
}

const node = createAztecNodeClient(NODE_URL);
await waitForNode(node);
const wallet = await EmbeddedWallet.create(node);
// The three genesis-funded accounts from @aztec-labs/accounts testing data.
// Creating them directly avoids the testing helper's JSON import issue on Node 24.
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
const fogAddress = (fogDeploy.contract?.address ?? fogDeploy.instance?.address);
if (!fogAddress) throw new Error("FogMock deployment returned no address");
const onwallzDeploy = await Contract.deploy(wallet, onwallzArtifact, [fogAddress]).send({
  from: deployer,
});
const onwallzAddress = onwallzDeploy.contract?.address ?? onwallzDeploy.instance?.address;
if (!onwallzAddress) throw new Error("OnWallz deployment returned no address");
console.log("deployed OnWallz", onwallzAddress.toString(), "Fog", fogAddress.toString());

const wallContract = Contract.at(onwallzAddress, onwallzArtifact, wallet);
const aliceName = textField("alice");
const bobName = textField("bob");

const createAlice = await wallContract.methods.create(aliceName, 5).send({ from: alice });
await checkTx("create(alice)", createAlice.receipt.txHash, onwallzAddress, alice);
await wallContract.methods.create(bobName, 3).send({ from: bob });

const aliceWall = await poseidon2Hash([aliceName, new Fr(5), new Fr(DOMAIN_WALL)]);
const bobWall = await poseidon2Hash([bobName, new Fr(3), new Fr(DOMAIN_WALL)]);

const write = await wallContract.methods
  .write_short(textField("hello"), 5, new Fr(101), aliceName, 5)
  .send({ from: bob });
await checkTx("write_short", write.receipt.txHash, onwallzAddress, bob);

const postId = await poseidon2Hash([aliceWall, new Fr(0)]);
const reply = await wallContract.methods
  .reply(aliceWall, postId, textField("reply"), 5)
  .send({ from: alice });
await checkTx("reply", reply.receipt.txHash, onwallzAddress, alice);

// Long paths use the 32-field public log shape.
const carolName = textField("carol");
const createCarol = await wallContract.methods.create(carolName, 5).send({ from: deployer });
await checkTx("create(carol)", createCarol.receipt.txHash, onwallzAddress, deployer);
const longText = Array.from({ length: 32 }, (_, i) => (i === 0 ? textField("hello-world") : Fr.ZERO));
const longWrite = await wallContract.methods
  .write(longText, 11, new Fr(202), aliceName, 5)
  .send({ from: deployer });
await checkTx("write", longWrite.receipt.txHash, onwallzAddress, deployer);
const longPostId = await poseidon2Hash([aliceWall, new Fr(1)]);
const longReply = await wallContract.methods
  .reply_long(aliceWall, longPostId, longText, 11)
  .send({ from: alice });
await checkTx("reply_long", longReply.receipt.txHash, onwallzAddress, alice);
console.log("long write and reply paths contain no author address in public outputs");
const tombstone = await wallContract.methods.tombstone(aliceWall, postId, new Fr(101)).send({ from: bob });
await checkTx("tombstone", tombstone.receipt.txHash, onwallzAddress, bob);
console.log("tombstone contains no author address in public outputs");

// Fog is the intentional owner-address exception: linking publishes the owner's
// address as the claimant, but no note author address.
const fog = Contract.at(fogAddress, fogArtifact, wallet);
const fogLabel = "alice";
const fogNode = await fogNodeFor(fogLabel);
const fogMeta = Fr.fromString(
  "0x" + (BigInt(2_000_000_000) << 64n).toString(16),
);
await fog.methods.set(fogNode, alice.toField(), fogMeta).send({ from: deployer });
const link = await wallContract.methods
  .link_fog(aliceWall, fogLabelField(fogLabel), fogLabel.length)
  .send({ from: alice });
await checkTx("link_fog", link.receipt.txHash, onwallzAddress, bob, alice);
const unlink = await wallContract.methods.unlink_fog(aliceWall).send({ from: alice });
await checkTx("unlink_fog", unlink.receipt.txHash, onwallzAddress, alice);
console.log("FogLinked: only the intended owner address exception is present; unlink is clean");

console.log("runtime privacy check passed for create, write_short, reply and Fog link");
await wallet.stop();
void bobWall;
