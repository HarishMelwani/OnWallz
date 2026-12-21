/** Deployment config. Dependency-free so it can be imported anywhere without
 *  pulling the Aztec SDK into the initial bundle. */
export const ONWALLZ_ADDRESS = (import.meta.env.VITE_ONWALLZ_ADDRESS ?? "").trim();

export const NODE_URL = (
  import.meta.env.VITE_NODE_URL ?? "https://aztec-testnet.drpc.org"
).trim();

export const CHAIN_ID_OVERRIDE = (import.meta.env.VITE_CHAIN_ID ?? "").trim();

export const VERSION_OVERRIDE = (import.meta.env.VITE_VERSION ?? "").trim();

/** Canonical wFJ PrivateFPC for Aztec 6.0.0: salt 1, no deployment. */
export const CANONICAL_FPC_ADDRESS =
  "0x0516ebb4f9c7988eb3cf6dd9459a47556f7a92db06b17cfa47ffb37fd35c6915";

/**
 * Private-fee gate. Empty means the canonical shared FPC; set VITE_FPC_ADDRESS
 * to the zero address to turn private fees off for a network.
 */
const configuredFpc = (import.meta.env.VITE_FPC_ADDRESS ?? "").trim();
export const FPC_ADDRESS =
  configuredFpc === `0x${"0".repeat(64)}` ? "" : configuredFpc || CANONICAL_FPC_ADDRESS;

/**
 * Testnet demo aid only. The canonical sponsored fee contract pays for the transaction,
 * which means it sees every note it pays for. Mainnet must use the private fee contract
 * instead. Set VITE_SPONSORED_TESTNET=0 to turn this off.
 */
export const SPONSOR_ADDRESS = "0x2d8fff82a3b0c15d0a89169e7d8d043e079ab94d52031f1de1e4972ebad169d3";
export const SPONSORED_TESTNET = (import.meta.env.VITE_SPONSORED_TESTNET ?? "1") !== "0";

export function hasSponsor(): boolean {
  return SPONSORED_TESTNET && isAddress(SPONSOR_ADDRESS);
}

export function hasFpc(): boolean {
  return FPC_ADDRESS.length > 0 && isAddress(FPC_ADDRESS);
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{64}$/;

const ZERO_ADDRESS = `0x${"0".repeat(64)}`;

/** A zero address is syntactically valid and means "nothing deployed". */
export function isAddress(value: string): boolean {
  const trimmed = value.trim();
  return ADDRESS_RE.test(trimmed) && trimmed.toLowerCase() !== ZERO_ADDRESS;
}

/** Read from ./contract.json at boot. This is the durable home of the address:
 *  a build ships it, and the dev server rewrites it on every deploy. */
let fromFile = "";

export async function loadContractFile(): Promise<string> {
  const res = await fetch(new URL("contract.json", document.baseURI));
  if (!res.ok) {
    throw new Error(`contract.json was not served (${res.status})`);
  }
  const json = (await res.json()) as { address?: unknown };
  if (typeof json.address !== "string") {
    throw new Error("contract.json has no address string");
  }
  // An empty address is a real state: nothing deployed yet. Anything else must
  // parse, or the app is pointing at a contract that does not exist.
  if (json.address.trim() === "") {
    fromFile = "";
    return fromFile;
  }
  if (!isAddress(json.address)) {
    throw new Error(`contract.json holds an invalid address: ${json.address}`);
  }
  fromFile = json.address.trim();
  return fromFile;
}

const STORAGE_KEY = "onwallz.contract";

/** Precedence: build env, then the shipped file, then a fresh in-browser deploy. */
export function liveAddress(): string {
  if (isAddress(ONWALLZ_ADDRESS)) return ONWALLZ_ADDRESS;
  if (isAddress(fromFile)) return fromFile;
  const stored = localStorage.getItem(STORAGE_KEY) ?? "";
  if (isAddress(stored)) return stored.trim();
  return "";
}

/** Remember a deploy for this browser session only; the file is the durable copy. */
export function saveAddress(address: string): void {
  if (!isAddress(address)) {
    throw new Error(`refusing to store a non-address: "${address}"`);
  }
  fromFile = address.trim();
  localStorage.setItem(STORAGE_KEY, address.trim());
}

/** Write the address to public/contract.json through the dev server. */
export async function persistAddress(address: string): Promise<void> {
  saveAddress(address);
  try {
    await fetch("/__onwallz/contract", { method: "POST", body: address.trim() });
  } catch {
    // a build has no dev server; env or the file already covers it
  }
}

export function hasContract(): boolean {
  return isAddress(liveAddress());
}
/** L2 protocol address of the fee juice contract (claims touch it). */
export const FEE_JUICE_ADDRESS = "0x0000000000000000000000000000000000000000000000000000000000000003";

/** Deployment is opt-in: set VITE_ALLOW_DEPLOY=1 only for a deploy session. */
export const ALLOW_DEPLOY = (import.meta.env.VITE_ALLOW_DEPLOY ?? "") === "1";
