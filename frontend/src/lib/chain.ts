/**
 * The on-chain half of walls.
 *
 * Every call goes through the connected wallet (Nulo), which simulates and
 * proves locally. None of these functions reveal the author: `write` takes no
 * author argument, because the contract has no field for one.
 */
import { Contract } from "@aztec-labs/aztec.js/contracts";
import {
  isClaimedDirect,
  readActivityDirect,
  readWallDirect,
  wallIdOf,
} from "./direct";
import { AztecAddress } from "@aztec-labs/aztec.js/addresses";
import { Fr } from "@aztec-labs/aztec.js/fields";
import { loadContractArtifact } from "@aztec-labs/stdlib/abi";
import rawArtifact from "../artifacts/onwallz.json";
import * as config from "./config";
import { FOG_REGISTRY } from "./fog";
import { NODE_URL } from "./config";
import { getWallet, isInAppWallet } from "./wallet";

/**
 * `aztec compile` emits a raw compilation artifact. Converting it to JSON and
 * back loses the typed field objects, so it is converted here, at runtime,
 * from the raw file.
 */
const artifact = loadContractArtifact(rawArtifact as never);

export function isConfigured(): boolean {
  return config.hasContract();
}

export function contractAddress(): string {
  return config.liveAddress();
}

async function rpc(method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(NODE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: unknown; error?: { message?: string } };
  if (json.error) throw new Error(json.error.message ?? "node error");
  return json.result;
}




/**
 * Sends are sent with normal fee handling: `skipFeeEnforcement` let the wallet
 * prompt without a balance, but it also left it unable to estimate the fee,
 * which showed up as "Couldn't estimate fee" in the approval window.
 */

/**
 * Fee payment has exactly two paths:
 *   1. the user's private Fee Juice balance in the shared wFJ PrivateFPC;
 *   2. the shared Fee Juice fallback (the testnet SponsoredFPC).
 *
 * The user's own wallet is never allowed to become the fee payer. If neither
 * path is available, the send fails instead of silently leaking the wallet.
 */
let sharedFeeMethod: unknown = null;
let sharedFeeError: string | null = null;

async function sharedFeeOptions(): Promise<Record<string, unknown> | null> {
  if (!config.hasSponsor()) return null;
  if (sharedFeeMethod) return { fee: { paymentMethod: sharedFeeMethod } };
  const wallet = getWallet();
  if (!wallet) return null;
  try {
    const [{ SponsoredFeePaymentMethod }, { SponsoredFPCContractArtifact }, { AztecAddress }, { createAztecNodeClient }] =
      await Promise.all([
        import("@aztec-labs/aztec.js/fee"),
        import("@aztec-labs/noir-contracts.js/SponsoredFPC"),
        import("@aztec-labs/aztec.js/addresses"),
        import("@aztec-labs/aztec.js/node"),
      ]);
    const sponsor = AztecAddress.fromStringUnsafe(config.SPONSOR_ADDRESS);
    const node = createAztecNodeClient(config.NODE_URL);
    const instance = await node.getContract(sponsor);
    if (!instance) return null;
    await wallet.registerContract(instance, SponsoredFPCContractArtifact);
    sharedFeeMethod = new SponsoredFeePaymentMethod(sponsor);
    return { fee: { paymentMethod: sharedFeeMethod } };
  } catch (err) {
    sharedFeeError = err instanceof Error ? err.message : String(err);
    console.warn("[onwallz] shared Fee Juice fallback unavailable:", err);
    return null;
  }
}

function requireFee(fee: Record<string, unknown>): Record<string, unknown> {
  const paymentMethod = (fee as { fee?: { paymentMethod?: unknown } }).fee?.paymentMethod;
  if (!paymentMethod) {
    throw new Error("no shared Fee Juice sponsor is available; direct wallet fee payment is disabled");
  }
  return fee;
}

/** Send one interaction through the active fee path. */
async function sendWithFee(call: unknown, from: AztecAddress): Promise<unknown> {
  const interaction = call as { send: (opts: unknown) => Promise<unknown> };
  const wallet = getWallet();
  if (!wallet) throw new Error("connect a wallet first");

  if (isInAppWallet()) {
    // The in-app wallet is the test wallet: it only uses the shared testnet
    // Sponsor payer. No private Fee Juice and no direct wallet fee payment.
    const shared = await sharedFeeOptions();
    if (!shared) {
      throw new Error(
        `the in-app wallet can only use the testnet Sponsor fee payer, and Sponsor is not available on this network${sharedFeeError ? `: ${sharedFeeError}` : ""}.`,
      );
    }
    return interaction.send({ from, ...SEND_OPTS, ...requireFee(shared) });
  }

  // External Nulo: OnWallz names exactly one payer, so Nulo cannot offer its
  // own third (wallet Fee Juice) option. Do not pre-simulate here; Nulo prices
  // the transaction once and shows the single chosen payer in its approval.
  const { getFeeMode } = await import("./feeMode");
  if (getFeeMode() === "sponsor") {
    const shared = await sharedFeeOptions();
    if (!shared) {
      throw new Error(
        `Sponsor fee payment is not available on this network${sharedFeeError ? `: ${sharedFeeError}` : ""}. Switch fees to Private Fee Juice.`,
      );
    }
    return interaction.send({ from, ...SEND_OPTS, ...requireFee(shared) });
  }

  if (!config.hasFpc()) {
    throw new Error("Private Fee Juice is not enabled in this build. Switch fees to Sponsor.");
  }
  try {
    const { privateFpcForWallet } = await import("./privateFee");
    const { paymentMethod } = await privateFpcForWallet(wallet, config.FPC_ADDRESS);
    return interaction.send({ from, ...SEND_OPTS, fee: { paymentMethod } });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(`could not set up private Fee Juice: ${raw}`);
  }
}

/**
 * Claim an L1 deposit and mint it into the user's private balance in the shared
 * wFJ FPC. On testnet this can be paid by the sponsored FPC; with an existing
 * private FPC balance it pays for itself. First-time mainnet activation needs
 * a separate self-paying claim and is not enabled here yet.
 */
export async function creditPrivateFee(
  claim: { amount: string; salt: string; leafIndex: string },
  from: string,
): Promise<void> {
  if (!config.hasFpc()) throw new Error("private fee juice is not enabled in this build");
  const wallet = getWallet();
  if (!wallet) throw new Error("connect a wallet first");
  const owner = AztecAddress.fromStringUnsafe(from);
  const { privateFpcForWallet, privateFeeBalance, MAX_PRIVATE_FEE_PER_TX } = await import("./privateFee");
  const { deriveBridgeSecret } = await import("./privateFee");
  const { BatchCall } = await import("@aztec-labs/aztec.js/contracts");
  const { FeeJuiceContract } = await import("@aztec-labs/aztec.js/protocol");
  const { PrivateFPCContract, estimateGasSettings, FPCFeePaymentMethod } = await import(
    "@alejoamiras/private-fee-juice"
  );
  const { createAztecNodeClient } = await import("@aztec-labs/aztec.js/node");
  const fpcInfo = await privateFpcForWallet(wallet, config.FPC_ADDRESS);
  const fpc = PrivateFPCContract.at(fpcInfo.address, wallet as never);
  const feeJuice = FeeJuiceContract.withWallet(wallet as never);
  const amount = BigInt(claim.amount);
  const salt = Fr.fromString(claim.salt);
  const leafIndex = Fr.fromString(claim.leafIndex);
  const { secret } = await deriveBridgeSecret(salt, owner);
  const batch = new BatchCall(wallet as never, [
    feeJuice.methods.claim(fpcInfo.address, amount, secret, leafIndex),
    fpc.methods.mint(amount, salt, leafIndex),
  ]);

  let fee: Record<string, unknown>;
  const shared = await sharedFeeOptions();
  if (shared) {
    fee = shared;
  } else {
    const balance = await privateFeeBalance(wallet, owner);
    if (balance === 0n) {
      throw new Error(
        "this deposit is ready, but first-time activation needs the testnet sponsor or a separate self-paying claim; no sponsor is available here",
      );
    }
    const paymentMethod = new FPCFeePaymentMethod(fpcInfo.address);
    const gasSettings = await estimateGasSettings(batch as never, {
      aztecNode: createAztecNodeClient(config.NODE_URL),
      from: owner,
      paymentMethod,
      maxAcceptableGasCost: MAX_PRIVATE_FEE_PER_TX,
    });
    fee = { fee: { paymentMethod, gasSettings } };
  }
  await batch.send({ from: owner, ...fee } as never);
}

const SEND_OPTS = {} as const;



/**
 * Options for a read-only view call.
 *
 * Nulo refuses to process contract simulation unless the contract address is
 * within the account's scope, so the contract is granted explicitly on every
 * view call. Writes are unaffected.
 */
function viewOpts(from: string) {
  // Only `from` is part of the wallet's simulate API. `additionalScopes` belongs
  // to send options; passing it here yields INVALID_PARAMS (-32602).
  return { from: AztecAddress.fromStringUnsafe(from) } as never;
}


/**
 * Reads go through the dev read service (reader.mjs) on the local node.
 *
 * The browser PXE fights the bundler - CommonJS interop failures and a SQLite
 * worker that the dev optimizer breaks - so reads run in Node against the same
 * chain and contract. This is a reader only: it stores nothing.
 */

// Registration is per wallet, not per page: a fresh in-page wallet has its own PXE and
// needs the artifact even if Nulo registered the same contract earlier.
const registeredFor = new WeakMap<object, string>();

/** The wallet needs the contract instance before it can execute a call. */
async function contract(): Promise<Contract> {
  const wallet = getWallet();
  if (!wallet) throw new Error("connect a wallet first");
  const address = contractAddress();
  if (!config.isAddress(address)) throw new Error("no contract address");

  if (registeredFor.get(wallet as object) !== address) {
    // Parse the instance through the SDK rather than raw JSON-RPC: a raw response holds
    // hex strings, and an embedded wallet's encoder expects Field objects.
    const { createAztecNodeClient } = await import("@aztec-labs/aztec.js/node");
    const node = createAztecNodeClient(config.NODE_URL);
    const instance = await node.getContract(AztecAddress.fromStringUnsafe(address));
    if (!instance) {
      throw new Error(`no contract instance at ${address} on this network`);
    }
    await (wallet as unknown as {
      registerContract(i: unknown, a: unknown): Promise<void>;
    }).registerContract(instance, artifact);
    registeredFor.set(wallet as object, address);
  }

  return Contract.at(AztecAddress.fromStringUnsafe(address), artifact as never, wallet as never);
}

/**
 * Publishes the contract from the connected account, so the wallet learns the
 * instance as a side effect of creating it. The fee comes from whatever the
 * wallet uses on that network — on testnet, the sponsored payer.
 */
export async function deployWalls(from: string): Promise<string> {
  const wallet = getWallet();
  if (!wallet) throw new Error("connect a wallet first");
  const deployment = Contract.deploy(wallet as never, artifact as never, [
    AztecAddress.fromStringUnsafe(FOG_REGISTRY),
  ]);
  const deployed = (await sendWithFee(deployment, AztecAddress.fromStringUnsafe(from))) as {
    contract?: { address: { toString(): string } };
    instance?: { address: { toString(): string } };
  };
  const address = (deployed.contract?.address ?? deployed.instance?.address)?.toString();
  if (!address) throw new Error("deployed, but no address came back");
  await config.persistAddress(address);
  const walletForAddress = getWallet();
  if (walletForAddress) registeredFor.set(walletForAddress as object, address);
  return address;
}

/* ---------- encoding ---------- */

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Pack up to 31 UTF-8 bytes into a field. Handles and display names only. */
export function toField(value: string): Fr {
  const bytes = enc.encode(value).slice(0, 31);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return Fr.fromString(hex === "" ? "0x0" : `0x${hex}`);
}

export function fromField(field: Fr): string {
  const hex = field.toString().replace(/^0x/, "");
  const padded = hex.length % 2 ? `0${hex}` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return dec.decode(bytes).replace(/\0+$/, "");
}

/**
 * Pack message text into 32 fields (992 bytes max). Notes that fit in three fields are
 * stored in public state; the text travels in a log tagged with the wall, so one read
 * a log instead of storage slots.
 */
export const MAX_TEXT_BYTES = 992;
export const STORED_TEXT_BYTES = 93;

/**
 * Fog packs a label left-aligned in a 31-byte field, unlike our own wall names. The
 * registry node only matches when the field is identical, so labels get their own packer.
 */
export function packFogLabel(label: string): Fr {
  const bytes = enc.encode(label).slice(0, 31);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const padded = hex + "00".repeat(31 - bytes.length);
  return Fr.fromString(`0x${padded}`);
}

export function packText(text: string): { fields: Fr[]; length: number } {
  const bytes = enc.encode(text).slice(0, MAX_TEXT_BYTES);
  const fields: Fr[] = [];
  for (let i = 0; i < 32; i++) {
    let hex = "";
    for (const b of bytes.slice(i * 31, (i + 1) * 31)) hex += b.toString(16).padStart(2, "0");
    fields.push(Fr.fromString(hex === "" ? "0x0" : `0x${hex}`));
  }
  return { fields, length: bytes.length };
}

export function unpackText(fields: Fr[]): string {
  const bytes: number[] = [];
  for (const f of fields) {
    const hex = f.toString().replace(/^0x/, "");
    const padded = hex.length % 2 ? `0${hex}` : hex;
    for (let i = 0; i < padded.length; i += 2) {
      const byte = parseInt(padded.slice(i, i + 2), 16);
      if (byte !== 0) bytes.push(byte);
    }
  }
  return dec.decode(new Uint8Array(bytes));
}

/**
 * A nonce whose top bits are the posting time. The contract treats the nonce as
 * opaque, it is already public, and the claim only hashes it, so the timestamp
 * costs no storage and needs no contract change. Readers decode it back.
 */
export function timestampedNonce(): Fr {
  const random = new Uint8Array(11); // 88 bits
  crypto.getRandomValues(random);
  let low = 0n;
  for (const b of random) low = (low << 8n) | BigInt(b);
  const ms = BigInt(Date.now());
  return new Fr((ms << 88n) | low);
}

export function randomNonce(): Fr {
  return timestampedNonce();
}

/* ---------- calls ---------- */


/**
 * Resolve a username to its wall id, exactly as `open_wall` derives it.
 *
 * Walls are keyed by poseidon2([name, len, DOMAIN_WALL]), NOT by the packed name,
 * so every read and write must go through this. Skipping it silently reads an
 * empty wall, which is why it lives here rather than at each call site.
 */
const wallIdCache = new Map<string, string>();

async function wallKey(handle: string, _from?: string): Promise<Fr> {
  const { wallIdOf: directWallId } = await import("./direct");
  return directWallId(handle);
}
export function wallLabel(field: Fr): string {
  const text = fromField(field);
  if (/^[a-z0-9_]{1,15}$/.test(text)) return text;
  return field.toString().slice(0, 10);
}

/**
 * Claim an OnWallz username. This is NOT X verification - it records that this
 * wallet claimed the name. Uniqueness is enforced on-chain by a nullifier.
 */
/**
 * Create your own wall. The name must be free; walls come from their owner, not from
 * the first note anyone leaves.
 */
export async function createWall(name: string, from: string) {
  const clean = name.trim().replace(/^@/, "").toLowerCase();
  if (!clean) throw new Error("username required");
  if (clean.length > 15) throw new Error("username too long");
  const packed = packText(clean);
  const c = await contract();
  return await sendWithFee(c.methods.create(packed.fields[0], packed.length), AztecAddress.fromStringUnsafe(from));
}

/**
 * The wall this wallet owns, read from its private ownership note.
 *
 * This is what survives a cleared browser: the claim lives in the wallet, not in
 * localStorage, so the interface asks the contract instead of trusting a cache.
 */
export async function myWall(from: string): Promise<string | null> {
  const c = await contract();
  const owner = AztecAddress.fromStringUnsafe(from);
  const result = await c.methods.my_wall(owner).simulate({ from: owner });
  const raw = BigInt(result.result.toString());
  if (raw === 0n) return null;
  let hex = raw.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    const b = parseInt(hex.slice(i, i + 2), 16);
    if (b === 0) break;
    bytes.push(b);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export async function isClaimed(wall: string, _from?: string): Promise<boolean> {
  return isClaimedDirect(wall);
}
export async function wallIdFor(name: string, from: string): Promise<string> {
  return (await wallKey(name, from)).toString();
}

/**
 * Wallets wrap contract reverts in an opaque message ("the wallet could not process
 * the request"), so we simulate first and translate the real reason into something a
 * person can act on.
 */
function explainRevert(err: unknown, wallName: string): Error {
  const raw = err instanceof Error ? err.message : String(err);
  if (/no such wall/i.test(raw)) {
    return new Error(`@${wallName} has not created a wall yet`);
  }
  if (/your own wall/i.test(raw)) {
    return new Error("that is your own wall. you cannot write on it");
  }
  if (/text too long/i.test(raw)) {
    return new Error(`that note is longer than ${MAX_TEXT_BYTES} bytes`);
  }
  if (/duplicate siloed nullifier|nullifier collision|R_NULLIFIER_INSERTION/i.test(raw)) {
    return new Error(`you already wrote on @${wallName} today. one note per wall per day`);
  }
  if (/only the wall owner/i.test(raw)) {
    return new Error("you cannot reply. only the wall owner can reply here.");
  }
  if (/not your post/i.test(raw)) {
    return new Error("it's not your note. only the post owner can withdraw it.");
  }
  if (/create your wall first/i.test(raw)) {
    return new Error("create your wall before writing on someone else's.");
  }
  if (/already replied/i.test(raw)) {
    return new Error("that note already has a reply");
  }
  if (/post is on another wall/i.test(raw)) {
    return new Error("that note is not on this wall");
  }
  if (/not registered/i.test(raw)) {
    return new Error(`@${wallName}.fog is not registered on Fog yet`);
  }
  if (/belongs to another account/i.test(raw)) {
    return new Error(`@${wallName}.fog belongs to another account`);
  }
  if (/has expired/i.test(raw)) {
    return new Error(`@${wallName}.fog has expired`);
  }
  if (/only the wall owner can link/i.test(raw)) {
    return new Error("only the wall's owner can link a Fog name");
  }
  if (/label too short|label too long/i.test(raw)) {
    return new Error("a .fog name is 3 to 31 characters");
  }
  if (/-32603|wallet could not process/i.test(raw)) {
    return new Error(
      "the wallet could not process this transaction. linking makes OnWallz call the Fog " +
        "registry, so the wallet needs that contract in scope: reload the page and try again. " +
        "if it keeps happening with Nulo, the in-app wallet has no scope limits.",
    );
  }
  return err instanceof Error ? err : new Error(raw);
}

const WRITE_CUTOFF_BUFFER_MS = 5 * 60 * 1000;

export async function writeOnWall(
  wall: string,
  text: string,
  from: string,
  identity?: { mode: 0 | 1; tag?: string },
  long = false,
) {
  const now = Date.now();
  const today = new Date(now);
  const nextMidnightUtc = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate() + 1,
  );
  if (now >= nextMidnightUtc - WRITE_CUTOFF_BUFFER_MS) {
    const minutes = Math.max(1, Math.ceil((nextMidnightUtc - now) / 60000));
    throw new Error(
      `notes need a few minutes to land before midnight UTC. ` +
        `please try again after 00:00 UTC (in about ${minutes} min).`,
    );
  }

  const { fields, length } = packText(text);
  const packed = packText(wall.trim().replace(/^@/, "").toLowerCase());
  const c = await contract();
  const sender = AztecAddress.fromStringUnsafe(from);
  // Short is the default and the cheaper path; anything over 31 bytes, or a note the
  // user explicitly marked long, takes the 32-field path.
  const useShort = !long && length > 0 && length <= 31;
  const nonce = randomNonce();
  const call = useShort
    ? c.methods.write_short(fields[0], length, nonce, packed.fields[0], packed.length)
    : c.methods.write(fields, length, nonce, packed.fields[0], packed.length);
  // Nulo simulates once itself before showing approval; a separate app-side
  // preflight makes the approval wait for two simulations. Only the embedded
  // wallet needs the preflight for friendly revert messages.
  if (isInAppWallet()) {
    try {
      await call.simulate({ from: sender });
    } catch (err) {
      throw explainRevert(err, wall.trim().replace(/^@/, "").toLowerCase());
    }
  }
  try {
    await sendWithFee(call, sender);
  } catch (err) {
    throw explainRevert(err, wall.trim().replace(/^@/, "").toLowerCase());
  }
  return nonce.toString();
}

/** Link a .fog name to a wall you own. The contract records the claim; clients verify it against Fog. */
export async function linkFog(wall: string, label: string, from: string) {
  const clean = label.trim().replace(/^@/, "").replace(/\.fog$/i, "").toLowerCase();
  const { checkFogName } = await import("./fog");
  const gate = await checkFogName(clean, from);
  if (gate.kind === "unregistered") throw new Error(`@${clean}.fog is not registered on Fog yet`);
  if (gate.kind === "other") {
    throw new Error(
      `@${clean}.fog belongs to ${gate.owner || "another account"}, but this wallet is ${from}. ` +
        `connect the wallet that owns the Fog name, or link from that wallet`,
    );
  }
  if (gate.kind === "error") throw new Error(`could not ask Fog right now: ${gate.message}`);
  const packedLabel = packFogLabel(clean);
  const c = await contract();
  const sender = AztecAddress.fromStringUnsafe(from);
  const wallField = await wallKey(wall, from);
  const call = c.methods.link_fog(wallField, packedLabel, clean.length);
  console.info("[onwallz] link: simulating", {
    wall: wallField.toString(),
    label: clean,
    from,
  });
  if (isInAppWallet()) {
    try {
      await call.simulate({ from: sender });
    } catch (err) {
      console.error("[onwallz] link: simulation failed", err);
      throw explainRevert(err, clean);
    }
  }
  try {
    return await sendWithFee(call, sender);
  } catch (err) {
    throw explainRevert(err, clean);
  }
}

/** Remove the .fog link from a wall you own. The badge goes, the notes stay. */
export async function unlinkFog(wall: string, from: string) {
  const c = await contract();
  const sender = AztecAddress.fromStringUnsafe(from);
  const wallField = await wallKey(wall, from);
  const call = c.methods.unlink_fog(wallField);
  if (isInAppWallet()) {
    try {
      await call.simulate({ from: sender });
    } catch (err) {
      throw explainRevert(err, wall);
    }
  }
  try {
    return await sendWithFee(call, sender);
  } catch (err) {
    throw explainRevert(err, wall);
  }
}

/** Deterministic wall id for a username, as computed on-chain. */
export async function replyToPost(wall: string, postId: string, text: string, from: string, long = false) {
  const c = await contract();
  const key = await wallKey(wall, from);

  // Local rows identify a note as "handle:index"; the contract wants
  // poseidon2(wall, index), which we can hash here.
  let fieldId = postId;
  if (postId.includes(":")) {
    const [handle, rawIndex] = postId.split(":");
    const wallField = await wallKey(handle || wall, from);
    const { poseidon2Hash } = await import("@aztec-labs/foundation/crypto/poseidon");
    fieldId = (await poseidon2Hash([wallField, new Fr(Number(rawIndex))])).toString();
  }

  const sender = AztecAddress.fromStringUnsafe(from);
  const { fields, length } = packText(text);
  const useShort = !long && length > 0 && length <= 31;
  const call = useShort
    ? c.methods.reply(key, Fr.fromString(fieldId), fields[0], length)
    : c.methods.reply_long(key, Fr.fromString(fieldId), fields, length);
  // Nulo runs its own simulation for approval; skip the duplicate preflight for it.
  if (isInAppWallet()) {
    try {
      await call.simulate({ from: sender });
    } catch (err) {
      throw explainRevert(err, wall.trim().replace(/^@/, "").toLowerCase());
    }
  }
  try {
    return await sendWithFee(call, sender);
  } catch (err) {
    throw explainRevert(err, wall.trim().replace(/^@/, "").toLowerCase());
  }
}

/**
 * The handle owned by an address, or null. This is what restores a wall after
 * the browser has forgotten everything: the contract is the source of truth.
 */
export async function pageOf(owner: string, from: string): Promise<string | null> {
  const c = await contract();
  const handle = (await c
    .methods.page_of(AztecAddress.fromStringUnsafe(owner))
    .simulate(viewOpts(from))) as unknown as Fr;
  if (!handle || handle.equals(Fr.ZERO)) return null;
  const name = fromField(handle);
  return name.length ? name : null;
}

export async function readPage(handle: string, from: string) {
  const c = await contract();
  const [owner, display, count] = (await c
    .methods.page(await wallKey(handle, from))
    .simulate(viewOpts(from))) as unknown as [unknown, Fr, unknown];
  return {
    owner: String(owner),
    display: fromField(display),
    count: Number(count),
  };
}

export async function readPost(wall: string, index: number, from: string) {
  const c = await contract();
  const [text, length, mode, tag] = (await c
    .methods.read_post(await wallKey(wall, from), index)
    .simulate(viewOpts(from))) as unknown as [Fr[], unknown, unknown, Fr];
  return {
    text: unpackText(text),
    length: Number(length),
    mode: Number(mode),
    // 0 when anonymous; a self-declared handle tag when the writer chose public.
    tag: tag.equals(Fr.ZERO) ? null : fromField(tag),
  };
}
/**
 * Read every note on a wall straight from the contract. The local store is only
 * a cache: this is what makes the chain authoritative for the wall view.
 */
export async function readWall(wall: string, _from?: string, forceTexts = false) {
  // Straight from public storage: no server, no PXE, works on a static deploy.
  const data = await readWallDirect(wall, forceTexts);
  return data.posts.map((p) => ({
    index: p.index,
    id: p.id,
    nonce: p.nonce,
    text: p.text,
    mode: p.mode,
    tag: p.tag,
    replied: p.replied,
    replyText: p.replyText,
    ts: p.ts,
    long: p.long,
    deleted: p.deleted,
  }));
}
export async function readActivity(limit: number, _from?: string) {
  const rows = (await readActivityDirect(limit)).filter((it) => !it.deleted);
  return rows.map((it) => ({
    seq: it.seq,
    wall: it.wall,
    handle: it.handle,
    postId: `${it.wall}:${it.index}`,
    text: it.text,
    mode: it.mode,
    tag: null,
    replied: false,
    replyText: null,
    ts: it.ts,
  }));
}
