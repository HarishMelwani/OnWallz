export type FeeMode = "private" | "sponsor";

const KEY = "onwallz.feeMode";

/** User-selected fee path. Defaults to private Fee Juice. */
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
    // ignore unavailable storage; the current dialog still uses its state
  }
}
