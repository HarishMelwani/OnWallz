import { useEffect, useState } from "react";
import type { WalletState } from "../lib/wallet";
import { Logo } from "./Logo";

type Props = {
  me: string | null;
  wallet: WalletState;
  onHome: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onOpenInApp: () => void;
  onOpenFeeBridge: () => void;
  onOpenFeeSelection: () => void;
  meVerified: boolean;
};

function short(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function Topbar({ me, wallet, onHome, onConnect, onDisconnect, onOpenInApp, onOpenFeeBridge, onOpenFeeSelection, meVerified }: Props) {
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    if (wallet.status !== "discovering") {
      setWaited(0);
      return;
    }
    const startedAt = Date.now();
    const id = setInterval(() => setWaited(Math.floor((Date.now() - startedAt) / 1000)), 500);
    return () => clearInterval(id);
  }, [wallet.status]);

  const connected = wallet.status === "connected" && !!wallet.address;
  const busy =
    wallet.status === "discovering" ||
    wallet.status === "connecting" ||
    wallet.status === "awaiting-approval";
  const reconnectNulo =
    !connected &&
    !busy &&
    localStorage.getItem("onwallz.connected") === "1" &&
    localStorage.getItem("onwallz.walletKind") === "nulo";

  return (
    <header className="topbar">
      <a
        href="#/"
        className="wordmark"
        onClick={(e) => {
          e.preventDefault();
          onHome();
        }}
      >
        <Logo />
        <span className="wordmark-text">
          OnWallz<span className="dot">.</span>
        </span>
      </a>

      <span
        className="testnet-tag"
        title="OnWallz is on Aztec testnet. Walls and notes may be reset during testing."
      >
        testnet, data may reset
      </span>

      <a className="btn ghost sm" href="#/feed" style={{ marginLeft: 8 }}>
        feed
      </a>

      <button
        className="btn ghost sm"
        type="button"
        onClick={onOpenFeeBridge}
        title="fee bridge"
        style={{ marginLeft: 6 }}
      >
        fee bridge
      </button>

      <button
        className="btn ghost sm"
        type="button"
        onClick={onOpenFeeSelection}
        title="fee selection"
        style={{ marginLeft: 6 }}
      >
        fee selection
      </button>




      <span className="spacer" />

      {me && <span className={`at${meVerified ? " verified" : ""}`}>@{me}</span>}

      {connected ? (
        <span className="row" style={{ gap: 6 }}>
          <span className="chip connected mono" title={wallet.address ?? undefined}>
            <span className="dot" />
            {short(wallet.address!)}
          </span>
          <button className="btn ghost sm" onClick={onDisconnect} title="disconnect this wallet">
            disconnect
          </button>
        </span>
      ) : busy ? (
        <span className="chip mono muted">
          <span className="dot pending" />
          {wallet.status === "discovering"
            ? waited >= 2
              ? `waking Nulo… ${waited}s`
              : "looking for Nulo…"
            : wallet.status === "connecting"
              ? "opening Nulo…"
              : "approve in Nulo…"}
        </span>
      ) : (
        <span className="row" style={{ gap: 6 }}>
          <button
            className="btn sm"
            onClick={onConnect}
            title={
              reconnectNulo
                ? "your Nulo session ended when the page refreshed"
                : (wallet.error ?? "connect Nulo")
            }
          >
            {reconnectNulo ? "reconnect Nulo" : "connect Nulo"}
          </button>
          <button
            className="btn ghost sm"
            onClick={onOpenInApp}
            title="no extension needed: create a wallet in this browser"
          >
            in-app wallet
          </button>
        </span>
      )}

    </header>
  );
}