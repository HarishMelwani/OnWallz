import { useEffect, useRef, useState } from "react";
import { hasSponsor } from "../lib/config";
import { isInAppWallet } from "../lib/wallet";
import { getFeeMode, setFeeMode, type FeeMode } from "../lib/feeMode";

type Props = {
  walletConnected: boolean;
  onClose: () => void;
};

export function FeeSelection({ walletConnected, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<FeeMode>(() => getFeeMode());
  const inApp = walletConnected && isInAppWallet();

  useEffect(() => {
    const focusTimer = window.setTimeout(() => {
      dialogRef.current?.querySelector<HTMLElement>("button")?.focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  function choose(next: FeeMode) {
    setMode(next);
    setFeeMode(next);
  }

  return (
    <div
      ref={dialogRef}
      className="verify-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fee-selection-title"
    >
      <div className="verify-card" style={{ width: "min(460px, 100%)", alignItems: "stretch", textAlign: "left" }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <p className="eyebrow" id="fee-selection-title" style={{ margin: 0 }}>
            fee selection
          </p>
          <button className="btn ghost sm" type="button" onClick={onClose}>
            close
          </button>
        </div>

        {inApp ? (
          <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
            The in-app test wallet uses the testnet Sponsor payer only. No choice is needed.
          </p>
        ) : (
          <>
            <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
              Choose the fee payer OnWallz sends to Nulo. Nulo&rsquo;s approval will show only
              the selected payer.
            </p>
            <div className="stack" style={{ gap: 8 }}>
              <button
                type="button"
                className={`btn${mode === "private" ? " primary" : ""}`}
                onClick={() => choose("private")}
                style={{ justifyContent: "flex-start" }}
              >
                private Fee Juice
              </button>
              <button
                type="button"
                className={`btn${mode === "sponsor" ? " primary" : ""}`}
                onClick={() => choose("sponsor")}
                disabled={!hasSponsor()}
                title={hasSponsor() ? "testnet shared payer" : "not available on this network"}
                style={{ justifyContent: "flex-start" }}
              >
                sponsor
              </button>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              {mode === "private"
                ? "selected: private Fee Juice. Nulo shows Pay Fee."
                : "selected: sponsor. Nulo shows Sponsor Unconditionally."}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
