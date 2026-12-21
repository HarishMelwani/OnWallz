export type FeeMode = "private" | "sponsor";

const KEY = "onwallz.feeMode";

/** Saved fee choice for external-wallet sends. */
export function getFeeMode(): FeeMode {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === "private" || stored === "sponsor") return stored;
  } catch {
    // ignore unavailable storage
  }
  return "private";
}

export function setFeeMode(mode: FeeMode): void {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // ignore unavailable storage
  }
}
