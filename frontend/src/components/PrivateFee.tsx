import { useEffect, useRef, useState } from "react";
import { FPC_ADDRESS, hasFpc, hasSponsor } from "../lib/config";
import { getWallet, isInAppWallet } from "../lib/wallet";
import { getFeeMode, setFeeMode, type FeeMode } from "../lib/feeMode";

type Props = {
  address: string | null;
  walletConnected: boolean;
  onConnectAztec: () => void;
  onClose: () => void;
};

type L1Connection = {
  address: string;
  chainName: string;
  hasFaucet: boolean;
};

type PendingClaim = {
  amount: string;
  salt: string;
  leafIndex: string;
  messageHash: string;
  txHash: string;
  status?: "depositing";
};

function formatFee(value: bigint): string {
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n).toString().padStart(18, "0").slice(0, 4).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function formatStored(value: string): string {
  try {
    return formatFee(BigInt(value));
  } catch {
    return "0";
  }
}

function short(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

export function PrivateFee({ address, walletConnected, onConnectAztec, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [l1, setL1] = useState<L1Connection | null>(null);
  const [l1Busy, setL1Busy] = useState(false);
  const [mode, setMode] = useState<FeeMode>(() => getFeeMode());
  const [balance, setBalance] = useState<bigint | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingClaim | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    const focusTimer = window.setTimeout(() => {
      dialogRef.current?.querySelector<HTMLElement>("button, input")?.focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose, busy]);

  useEffect(() => {
    setPending(address ? loadPending(address) : null);
    setBalance(null);
    void refreshBalance();
    // refresh whenever the connected Aztec account changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, walletConnected]);

  function loadPending(owner: string): PendingClaim | null {
    try {
      const key = `onwallz.privateFee.pending.${FPC_ADDRESS.toLowerCase()}.${owner.toLowerCase()}`;
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PendingClaim>;
      if (!parsed.amount || !parsed.salt || !parsed.leafIndex || !parsed.messageHash || !parsed.txHash) {
        return { ...parsed, status: "depositing" } as PendingClaim;
      }
      return parsed as PendingClaim;
    } catch {
      return null;
    }
  }

  async function refreshBalance() {
    if (!walletConnected || !address || !hasFpc()) return;
    const wallet = getWallet();
    if (!wallet) return;
    setBalanceError(null);
    try {
      const [{ AztecAddress }, fee] = await Promise.all([
        import("@aztec-labs/aztec.js/addresses"),
        import("../lib/privateFee"),
      ]);
      await fee.privateFpcForWallet(wallet, FPC_ADDRESS);
      setBalance(await fee.privateFeeBalance(wallet, AztecAddress.fromStringUnsafe(address)));
    } catch (err) {
      setBalanceError(err instanceof Error ? err.message : String(err));
    }
  }

  async function connectL1() {
    setL1Busy(true);
    setError(null);
    try {
      const bridge = await import("../lib/privateFeeBridge");
      const next = await bridge.connectPrivateFeeL1();
      setL1({
        address: next.address,
        chainName: next.chainName,
        hasFaucet: next.hasFaucet,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setL1Busy(false);
    }
  }

  async function bridge() {
    if (!address || !l1) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    setStatus("preparing the L1 deposit…");
    try {
      const bridgeLib = await import("../lib/privateFeeBridge");
      const claim = await bridgeLib.fundPrivateFee({
        claimer: address,
        amount: undefined,
        onStatus: setStatus,
      });
      setPending(claim);
      setStatus("waiting for the L1→L2 message…");
      await bridgeLib.waitForPrivateFeeMessage(claim.messageHash);
      setStatus("minting private Fee Juice on Aztec…");
      const chain = await import("../lib/chain");
      await chain.creditPrivateFee(claim, address);
      bridgeLib.clearPendingPrivateFee(address);
      setPending(null);
      setFeeMode("private");
      setMode("private");
      await refreshBalance();
      setSuccess(`added ${formatFee(BigInt(claim.amount))} Fee Juice to your private balance`);
      setStatus("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus("");
      setPending(loadPending(address));
    } finally {
      setBusy(false);
    }
  }

  async function activatePending() {
    if (!address || !pending || pending.status === "depositing") return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const bridgeLib = await import("../lib/privateFeeBridge");
      setStatus("waiting for the L1→L2 message…");
      await bridgeLib.waitForPrivateFeeMessage(pending.messageHash);
      setStatus("minting private Fee Juice on Aztec…");
      const chain = await import("../lib/chain");
      await chain.creditPrivateFee(pending, address);
      bridgeLib.clearPendingPrivateFee(address);
      setPending(null);
      setFeeMode("private");
      setMode("private");
      await refreshBalance();
      setSuccess("private Fee Juice credit is ready");
      setStatus("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus("");
    } finally {
      setBusy(false);
    }
  }

  const inApp = isInAppWallet();
  const canActivate = pending && pending.status !== "depositing";
  const canBridge = hasFpc() && Boolean(address) && walletConnected && Boolean(l1?.hasFaucet);

  return (
    <div
      ref={dialogRef}
      className="verify-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fee-title"
    >
      <div className="verify-card" style={{ width: "min(500px, 100%)", alignItems: "stretch", textAlign: "left" }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <p className="eyebrow" id="fee-title" style={{ margin: 0 }}>
            private fee juice
          </p>
          <button className="btn ghost sm" type="button" onClick={onClose} disabled={busy}>
            close
          </button>
        </div>

        <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
          Private Fee Juice uses your private balance in the shared wFJ FPC. Sponsor uses
          the shared testnet payer and is weaker for privacy. With Nulo, choose the fee
          option in Nulo&rsquo;s approval; the in-app wallet uses the selection here.
        </p>

        {walletConnected && !inApp ? (
          <p className="hint" style={{ margin: 0 }}>
            Nulo asks you to choose Private Fee Juice or Sponsor in its transaction approval.
          </p>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            <p className="hint" style={{ margin: 0 }}>fee payment</p>
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className={`btn sm${mode === "private" ? " primary" : " ghost"}`}
                onClick={() => {
                  setMode("private");
                  setFeeMode("private");
                }}
              >
                private Fee Juice
              </button>
              <button
                type="button"
                className={`btn sm${mode === "sponsor" ? " primary" : " ghost"}`}
                onClick={() => {
                  setMode("sponsor");
                  setFeeMode("sponsor");
                }}
                disabled={!hasSponsor()}
                title={hasSponsor() ? "testnet shared payer" : "not available on this network"}
              >
                sponsor
              </button>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              {mode === "private"
                ? "sends use your private Fee Juice balance; if it is empty, add credit below."
                : "sends use the testnet shared Sponsor payer."}
            </p>
          </div>
        )}

        {!hasFpc() && (
          <p className="hint" style={{ margin: 0 }}>
            private fees are not enabled in this build.
          </p>
        )}

        {hasFpc() && (
          <>
            <div className="stack" style={{ gap: 8 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                <span className="hint" style={{ margin: 0 }}>ethereum wallet</span>
                {l1 ? (
                  <span className="chip connected mono" title={l1.address}>
                    <span className="dot" />
                    {l1.chainName} · {short(l1.address)}
                  </span>
                ) : (
                  <button className="btn sm" type="button" onClick={() => void connectL1()} disabled={l1Busy || busy}>
                    {l1Busy ? "connecting…" : "connect ethereum"}
                  </button>
                )}
              </div>

              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                <span className="hint" style={{ margin: 0 }}>aztec wallet</span>
                {walletConnected && address ? (
                  <span className="chip connected mono" title={address}>
                    <span className="dot" />
                    {short(address)}
                  </span>
                ) : (
                  <button className="btn sm" type="button" onClick={onConnectAztec} disabled={busy}>
                    connect aztec wallet
                  </button>
                )}
              </div>
            </div>

            {walletConnected && address && (
              <div className="card pad" style={{ padding: 14, boxShadow: "none" }}>
                <p className="hint" style={{ margin: 0 }}>private balance</p>
                <h3 style={{ margin: "4px 0 0" }}>
                  {balance === null ? (balanceError ? "unavailable" : "reading…") : `${formatFee(balance)} Fee Juice`}
                </h3>
                {balanceError && <p className="hint" style={{ margin: "6px 0 0" }}>{balanceError}</p>}
              </div>
            )}

            {pending && (
              <div className="notice" style={{ margin: 0 }}>
                {pending.status === "depositing"
                  ? "an L1 deposit is still pending."
                  : `a ready claim is waiting: ${formatStored(pending.amount)} Fee Juice.`}
                {canActivate && (
                  <div style={{ marginTop: 10 }}>
                    <button className="btn primary sm" type="button" onClick={() => void activatePending()} disabled={busy}>
                      {busy && status ? status : "activate credit"}
                    </button>
                  </div>
                )}
              </div>
            )}

            {l1 && !l1.hasFaucet && (
              <p className="hint" style={{ margin: 0 }}>
                mainnet funding is paused; no L1 deposit will be requested yet.
              </p>
            )}

            <button
              className="btn primary"
              type="button"
              onClick={() => void bridge()}
              disabled={!canBridge || busy || Boolean(canActivate)}
            >
              {busy ? status || "bridging…" : "bridge"}
            </button>

            {!l1 && hasFpc() && (
              <p className="hint" style={{ margin: 0 }}>
                connect an Ethereum wallet on the fee network to bridge Fee Juice.
              </p>
            )}
          </>
        )}

        {status && !busy && <p className="hint" style={{ margin: 0 }}>{status}</p>}
        {error && <p className="hint" style={{ margin: 0, color: "var(--danger, #b00020)" }}>{error}</p>}
        {success && <p className="hint" style={{ margin: 0 }}>{success}</p>}
      </div>
    </div>
  );
}
