import { useEffect, useRef, useState } from "react";
import { FPC_ADDRESS, hasFpc } from "../lib/config";
import { getWallet } from "../lib/wallet";

type Props = {
  address: string | null;
  walletConnected: boolean;
  onClose: () => void;
};

type Network = { chainId: number; hasFaucet: boolean; chainName: string };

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

export function PrivateFee({ address, walletConnected, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [network, setNetwork] = useState<Network | null>(null);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingClaim | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string>("");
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
    if (!hasFpc()) return;
    let cancelled = false;
    void import("../lib/privateFeeBridge")
      .then((bridge) => bridge.privateFeeNetwork())
      .then((next) => {
        if (!cancelled) setNetwork(next);
      })
      .catch((err) => {
        if (!cancelled) setNetworkError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  useEffect(() => {
    setPending(address ? (loadPending(address) as PendingClaim | null) : null);
    setBalance(null);
    void refreshBalance();
    // intentional: refresh when the connected account changes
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

  async function fund() {
    if (!address) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    setStatus("preparing the L1 deposit…");
    try {
      const bridge = await import("../lib/privateFeeBridge");
      const claim = await bridge.fundPrivateFee({
        claimer: address,
        amount: undefined,
        onStatus: setStatus,
        onTxHash: (hash) => setPending((p) => (p ? { ...p, txHash: hash } : p)),
      });
      setPending(claim);
      setStatus("waiting for the L1→L2 message…");
      await bridge.waitForPrivateFeeMessage(claim.messageHash);
      setStatus("minting private Fee Juice on Aztec…");
      const chain = await import("../lib/chain");
      await chain.creditPrivateFee(claim, address);
      bridge.clearPendingPrivateFee(address);
      setPending(null);
      await refreshBalance();
      setSuccess(`added ${formatFee(BigInt(claim.amount))} Fee Juice to your private balance`);
      setStatus("");
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      setError(raw);
      setStatus("");
      setPending(loadPending(address) as PendingClaim | null);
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
      const bridge = await import("../lib/privateFeeBridge");
      setStatus("waiting for the L1→L2 message…");
      await bridge.waitForPrivateFeeMessage(pending.messageHash);
      setStatus("minting private Fee Juice on Aztec…");
      const chain = await import("../lib/chain");
      await chain.creditPrivateFee(pending, address);
      bridge.clearPendingPrivateFee(address);
      setPending(null);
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

  const canActivate = pending && pending.status !== "depositing";
  const faucetAmount = network?.hasFaucet;

  return (
    <div
      ref={dialogRef}
      className="verify-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fee-title"
    >
      <div className="verify-card" style={{ width: "min(560px, 100%)", alignItems: "stretch", textAlign: "left" }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <p className="eyebrow" id="fee-title" style={{ margin: 0 }}>
            private fee juice
          </p>
          <button className="btn ghost sm" type="button" onClick={onClose} disabled={busy}>
            close
          </button>
        </div>

        <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
          Fees are paid by the shared wFJ Fee Payment Contract, so the public fee payer is
          the same address for every OnWallz user. Your Fee Juice balance is private and
          can be used by any app that uses the same FPC.
        </p>

        {!hasFpc() && (
          <p className="hint" style={{ margin: 0 }}>
            private fees are not enabled in this build.
          </p>
        )}

        {hasFpc() && !walletConnected && (
          <p className="hint" style={{ margin: 0 }}>
            connect a wallet in the top bar first.
          </p>
        )}

        {hasFpc() && walletConnected && (
          <>
            <div className="card pad" style={{ padding: 16, boxShadow: "none" }}>
              <p className="eyebrow" style={{ margin: 0, marginBottom: 6 }}>
                your private balance
              </p>
              <h3 style={{ margin: 0 }}>
                {balance === null ? (balanceError ? "unavailable" : "reading…") : `${formatFee(balance)} Fee Juice`}
              </h3>
              {balanceError && <p className="hint" style={{ margin: "6px 0 0" }}>{balanceError}</p>}
            </div>

            {pending && (
              <div className="notice" style={{ margin: 0 }}>
                {pending.status === "depositing"
                  ? "an L1 deposit is still pending. Check your L1 wallet before starting another."
                  : `a ready claim is waiting: ${formatStored(pending.amount)} Fee Juice.`}
                {canActivate && (
                  <div style={{ marginTop: 10 }}>
                    <button className="btn primary sm" type="button" onClick={() => void activatePending()} disabled={busy}>
                      {busy && status ? status : "activate this credit"}
                    </button>
                  </div>
                )}
              </div>
            )}

            {networkError && <p className="hint" style={{ margin: 0, color: "var(--danger, #b00020)" }}>{networkError}</p>}

            {!network && !networkError && (
              <p className="hint" style={{ margin: 0 }}>checking the L1 bridge…</p>
            )}

            {network && (
              <>
                {faucetAmount ? (
                  <>
                    <p className="hint" style={{ margin: 0 }}>
                      {network.chainName} testnet faucet adds its fixed test amount once per deposit.
                    </p>
                    <button
                      className="btn primary"
                      type="button"
                      onClick={() => void fund()}
                      disabled={busy || !address || Boolean(canActivate)}
                    >
                      {busy ? status || "working…" : "add test private Fee Juice"}
                    </button>
                  </>
                ) : (
                  <p className="hint" style={{ margin: 0 }}>
                    mainnet funding is paused until the separate self-paying activation
                    path is enabled. No L1 deposit will be requested here yet.
                  </p>
                )}
              </>
            )}

            <p className="hint" style={{ margin: 0 }}>
              Requires an Ethereum wallet on {network?.chainName ?? "L1"} for the deposit. The
              Fee Juice is held by the shared wFJ FPC, not by OnWallz.
            </p>
          </>
        )}

        {status && !busy && <p className="hint" style={{ margin: 0 }}>{status}</p>}
        {error && <p className="hint" style={{ margin: 0, color: "var(--danger, #b00020)" }}>{error}</p>}
        {success && <p className="hint" style={{ margin: 0 }}>{success}</p>}
      </div>
    </div>
  );
}
