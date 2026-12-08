/**
 * Notes this browser wrote, so their author can withdraw them.
 *
 * Authorship is never on chain, so the only way the UI can offer a withdraw
 * button is a local record. It stores the public nonce, which is exactly what
 * the contract needs to prove the author; nothing secret is kept here.
 */
import { liveAddress } from "./config";

export type Mine = { wall: string; id: string; index: number; nonce: string };

const KEY = "onwallz.mine.v1";

type Book = Record<string, Mine[]>;

function book(): Book {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Book) : {};
  } catch {
    return {};
  }
}

function save(b: Book) {
  localStorage.setItem(KEY, JSON.stringify(b));
}

function norm(wall: string): string {
  return wall.trim().replace(/^@/, "").toLowerCase();
}

function list(): Mine[] {
  return book()[liveAddress()] ?? [];
}

export function rememberNote(entry: Mine) {
  const b = book();
  const key = liveAddress();
  const rows = b[key] ?? [];
  const wall = norm(entry.wall);
  const existing = rows.findIndex((r) => r.wall === wall && r.nonce === entry.nonce);
  if (existing >= 0) rows[existing] = { ...rows[existing], ...entry, wall };
  else rows.push({ ...entry, wall });
  b[key] = rows.slice(-200);
  save(b);
}

/** True when this note's nonce matches a note this browser wrote. */
export function isMine(wall: string, id: string, nonce: string): boolean {
  const wallKey = norm(wall);
  return list().some(
    (r) => r.wall === wallKey && (r.nonce === nonce || (r.id !== "" && r.id === id)),
  );
}

export function forgetNote(wall: string, id: string, nonce: string) {
  const b = book();
  const key = liveAddress();
  b[key] = (b[key] ?? []).filter(
    (r) => !(r.wall === norm(wall) && (r.nonce === nonce || (r.id !== "" && r.id === id))),
  );
  save(b);
}
