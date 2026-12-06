/**
 * The Fog badge: which `.fog` name a wall linked, read from the contract's own logs.
 *
 * Links live in events, not storage, because the contract is at its storage ceiling and
 * a badge is a fact with a date, not mutable state. The latest FogLinked for a wall,
 * not cancelled by a FogUnlinked, is the current link. It only counts while the Fog
 * registry still resolves that name to the claimant.
 */
import { liveAddress, NODE_URL } from "./config";
import { checkFogName } from "./fog";

// FogLinked(Field,Field,Field): wall, claimant, label.
const LINKED_TAG = "0x1d8e4dddd23bb444a3d61a5d23ad1581169354e2b21049c0507e23f602049b9e";
const UNLINKED_TAG = "0x1cadabccc4d93f12079e60fd65df378cb1136f87d279dc6ab122455dddc0c2b1";
const PAGE = 20;
const TTL = 30_000;

export type FogLink = {
  wall: string;
  claimant: string;
  label: string;
};

type Log = {
  logData: string[];
  blockNumber: number;
  txIndexWithinBlock: number;
  logIndexWithinTx: number;
};

let cache: Map<string, FogLink> | null = null;
let loadedAt = 0;
let inFlight: Promise<Map<string, FogLink>> | null = null;

const decoder = new TextDecoder();

/** Logs and the wallet carry the same wall id in different notations; compare as fields. */
function wallKey(value: bigint | string): string {
  return BigInt(value).toString();
}

function addressOf(field: string): string {
  return "0x" + BigInt(field).toString(16).padStart(64, "0");
}

function decodePacked(value: bigint): string {
  if (value === 0n) return "";
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    const b = parseInt(hex.slice(i, i + 2), 16);
    if (b === 0) break;
    bytes.push(b);
  }
  return decoder.decode(new Uint8Array(bytes));
}

async function logsForTag(tag: string): Promise<Log[]> {
  const out: Log[] = [];
  let afterLog: Record<string, unknown> | null = null;
  while (true) {
    const query = afterLog ? { tag, afterLog } : tag;
    const res = await fetch(NODE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "node_getPublicLogsByTags",
        params: [{ contractAddress: liveAddress(), tags: [query] }],
      }),
    });
    const json = (await res.json()) as { result?: Log[][]; error?: { message?: string } };
    if (json.error) throw new Error(json.error.message ?? "fog log query failed");
    const logs = json.result?.[0] ?? [];
    if (logs.length === 0) break;
    out.push(...logs);
    const last = logs[logs.length - 1];
    const next = {
      blockNumber: last.blockNumber,
      txIndexWithinBlock: last.txIndexWithinBlock,
      logIndexWithinTx: last.logIndexWithinTx,
    };
    if (
      afterLog &&
      next.blockNumber === afterLog.blockNumber &&
      next.txIndexWithinBlock === afterLog.txIndexWithinBlock &&
      next.logIndexWithinTx === afterLog.logIndexWithinTx
    ) break;
    afterLog = next;
    if (logs.length < PAGE) break;
  }
  return out;
}

export async function loadFogLinks(force = false): Promise<Map<string, FogLink>> {
  if (!force && cache && Date.now() - loadedAt < TTL) return cache;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const [linked, unlinked] = await Promise.all([logsForTag(LINKED_TAG), logsForTag(UNLINKED_TAG)]);
    const all = [
      ...linked.map((log) => ({ log, kind: "link" as const })),
      ...unlinked.map((log) => ({ log, kind: "unlink" as const })),
    ].sort(
      (a, b) =>
        a.log.blockNumber - b.log.blockNumber ||
        a.log.txIndexWithinBlock - b.log.txIndexWithinBlock ||
        a.log.logIndexWithinTx - b.log.logIndexWithinTx,
    );

    const map = new Map<string, FogLink>();
    for (const { log, kind } of all) {
      const data = (log.logData ?? []).map((hex) => BigInt(hex));
      if (data.length < 2) continue;
      const wall = wallKey(data[1]);
      if (kind === "unlink") {
        map.delete(wall);
        continue;
      }
      // [tag, wall, claimant, label]
      if (data.length < 4) continue;
      map.set(wall, {
        wall,
        claimant: addressOf(data[2].toString()),
        label: decodePacked(data[3]),
      });
    }
    cache = map;
    loadedAt = Date.now();
    inFlight = null;
    return map;
  })();

  return inFlight;
}

/** The link for a wall, but only while Fog resolves the name to the claimant. */
export async function verifiedFogLink(wallId: string): Promise<FogLink | null> {
  const links = await loadFogLinks();
  const link = links.get(wallKey(wallId));
  if (!link) return null;
  // Fog is the source of truth: an expired or transferred name stops resolving to the
  // claimant, and the badge disappears without the contract having to know.
  const gate = await checkFogName(link.label, link.claimant);
  if (gate.kind !== "owned") return null;
  return link;
}
