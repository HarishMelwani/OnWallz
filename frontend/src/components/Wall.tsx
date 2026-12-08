import { useEffect, useRef, useState } from "react";
import type { Snapshot } from "../lib/types";
import { canWrite, normAddress, postsFor } from "../lib/store";
import { isMine } from "../lib/mine";
import { timeAgo, untilTomorrow } from "../lib/format";
import { Sigil } from "./Sigil";
import { Composer } from "./Composer";
import { loadFogLinks, verifiedFogLink, type FogLink } from "../lib/fogLink";
import { primaryFogName } from "../lib/fog";
import { useVerifiedHandle } from "../lib/verifiedWalls";

type Props = {
  snap: Snapshot;
  handle: string;
  onWrite: (text: string, identity: { mode: 0 | 1; tag?: string }) => Promise<string | null>;
  onReply: (postId: string, text: string, long: boolean) => Promise<string | null>;
  onWithdraw: (postId: string, nonce: string) => Promise<string | null>;
  onHome: () => void;
  goCreate: () => void;
  walletConnected: boolean;
  onConnect: () => void;
  /** Whether the chain says this wall already has an owner. */
  wallClaimed: boolean | null;
  address: string | null;
  onLinkFog: (handle: string, label: string) => Promise<string | null>;
  onUnlinkFog: (handle: string) => Promise<string | null>;
};

export function Wall({
  snap,
  handle,
  onWrite,
  onReply,
  onWithdraw,
  onHome,
  goCreate,
  walletConnected,
  onConnect,
  wallClaimed,
  address,
  onLinkFog,
  onUnlinkFog,
}: Props) {
  const page = snap.pages[handle];
  const posts = postsFor(snap, handle);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [fogLink, setFogLink] = useState<FogLink | null>(null);
  const [fogBusy, setFogBusy] = useState(false);
  const [autoFog, setAutoFog] = useState<string | null>(null);
  const [fogError, setFogError] = useState<string | null>(null);
  // The newest note gets a brief highlight, so a landed write is unmistakable.
  const [landed, setLanded] = useState<number | null>(null);
  const prevCount = useRef(posts.length);
  useEffect(() => {
    if (posts.length > prevCount.current && posts.length > 0) {
      const newest = posts[posts.length - 1].index;
      setLanded(newest);
      const id = setTimeout(() => setLanded(null), 1200);
      prevCount.current = posts.length;
      return () => clearTimeout(id);
    }
    prevCount.current = posts.length;
  }, [posts.length]);
  const [replyText, setReplyText] = useState("");
  const [replyLong, setReplyLong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [replyElapsed, setReplyElapsed] = useState(0);
  useEffect(() => {
    if (!busy) {
      setReplyElapsed(0);
      return;
    }
    const started = Date.now();
    const id = setInterval(() => setReplyElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(id);
  }, [busy]);
  const [error, setError] = useState<string | null>(null);

  // Hooks must run on every render, including the "wall does not exist" branch, so
  // ownership is computed here and the effects live above the early return.
  const ownerNow = !!(page && snap.me && normAddress(page.owner) === snap.me.id);
  const handleVerified = useVerifiedHandle(handle);

  useEffect(() => {
    if (!ownerNow || !address || fogLink) return;
    let cancelled = false;
    (async () => {
      const name = await primaryFogName(address);
      if (!cancelled) setAutoFog(name);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ownerNow, address, fogLink]);

  useEffect(() => {
    if (!page) return;
    let cancelled = false;
    (async () => {
      const { wallIdOf } = await import("../lib/direct");
      const id = (await wallIdOf(handle)).toString();
      const found = await verifiedFogLink(id);
      if (!cancelled) setFogLink(found);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [handle, page]);

  if (!page) {
    // No wall yet: the name has not been created by its owner.
    return (
      <div className="card" style={{ overflow: "hidden" }}>
        <div className="wall-head">
          <Sigil seed={`page:${handle}`} size={52} />
          <div className="who grow">
            <h2>
              <span className={`at-title${handleVerified ? " verified" : ""}`}>@{handle}</span>
            </h2>
            <div className="hint">@{handle} has not created this wall yet.</div>
          </div>
        </div>

        <div className="composer">
          <div className="notice">
            <span className="grow">
              nobody can write here until @{handle} creates the wall. walls exist only
              after their owner makes one.
            </span>
            <button className="btn sm" onClick={onHome}>
              find a wall that exists
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isOwner = ownerNow;

  async function refreshFogLink(): Promise<void> {
    try {
      const { wallIdOf } = await import("../lib/direct");
      const id = (await wallIdOf(handle)).toString();
      setFogLink(await verifiedFogLink(id));
    } catch {
      setFogLink(null);
    }
  }

  async function linkAuto(): Promise<void> {
    if (!autoFog) return;
    setFogBusy(true);
    setFogError(null);
    const err = await onLinkFog(handle, autoFog);
    setFogBusy(false);
    if (err) {
      setFogError(err);
      return;
    }
    await loadFogLinks(true);
    await refreshFogLink();
  }

  async function removeFogLink(): Promise<void> {
    setFogBusy(true);
    setFogError(null);
    const err = await onUnlinkFog(handle);
    setFogBusy(false);
    if (err) {
      setFogError(err);
      return;
    }
    await loadFogLinks(true);
    setFogLink(null);
  }
  const check = canWrite(snap, handle);



  async function send(text: string, identity: { mode: 0 | 1; tag?: string }, long = false) {
    setBusy(true);
    setError(null);
    try {
      const err = await onWrite(text, identity);
      if (err) setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function submitReply(p: string) {
    if (!replyText.trim()) return;
    const bytes = new TextEncoder().encode(replyText.trim()).length;
    setBusy(true);
    setError(null);
    try {
      const err = await onReply(p, replyText.trim(), replyLong || bytes > 31);
      if (err) setError(err);
      else {
        setReplyTo(null);
        setReplyText("");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`card${fogLink ? " fog-verified-card" : ""}`} style={{ overflow: "hidden" }}>
      <div className="wall-head">
        <Sigil seed={`page:${handle}`} size={52} />
        <div className="who grow">
          <h2>{page.display}</h2>
          <div className="row" style={{ marginTop: 4 }}>
            <span className={`handle${handleVerified ? " verified" : ""}`}>{handle}</span>
            <span className="chip">
              {posts.length} {posts.length === 1 ? "note" : "notes"}
            </span>
            {isOwner && <span className="chip accent">yours</span>}
            {fogLink && (
              <span
                className="fog-verified"
                title={`verified by the Fog registry: this wall's owner holds ${fogLink.label}.fog`}
              >
                <span className="fog-verified-check" aria-hidden="true">
                  ✓
                </span>
                FogVerified
                <span className="fog-verified-name">{fogLink.label}.fog</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {isOwner && (
        <div className="composer">
          {fogLink ? (
            <div className="notice">
              <span className="grow">
                <span className="at">{fogLink.label}.fog</span> is linked to this wall.
              </span>
              <button className="btn ghost sm" disabled={fogBusy} onClick={() => void removeFogLink()}>
                {fogBusy ? "working…" : "unlink"}
              </button>
            </div>
          ) : autoFog ? (
            <div className="notice">
              <span className="grow">
                found <span className="at">{autoFog}.fog</span> for this wallet.
              </span>
              <button className="btn sm" disabled={fogBusy} onClick={() => void linkAuto()}>
                {fogBusy ? "working…" : "link"}
              </button>
            </div>
          ) : (
            <div className="notice">
              <span className="grow">
                no primary <span className="at">.fog</span> name found for this wallet. register
                one, or set an existing name as your primary on Fog, then reload.
              </span>
              <a className="btn sm" href="https://fog-testnet.huantian233.workers.dev/#/" target="_blank" rel="noreferrer">
                register at Fog
              </a>
            </div>
          )}
          {fogError && <div className="notice">{fogError}</div>}
        </div>
      )}

      {!isOwner && !walletConnected && (
        <div className="composer">
          <div className="notice">
            <span className="grow">connect a wallet to write here.</span>
            <button className="btn sm" onClick={onConnect}>
              connect Nulo
            </button>
          </div>
        </div>
      )}

      {!isOwner && walletConnected && check.status === "ready" && (
        <Composer mode="ready" ownerName={page.display} ownerVerified={handleVerified} busy={busy} onSend={(t, id, long) => send(t, id, long)} />
      )}


      {!isOwner && walletConnected && check.status === "blocked" && (
        <div className="composer">
          <div className="notice">
            you&rsquo;ve written on this wall today. the next window opens in{" "}
            <strong>{untilTomorrow()}</strong>.
          </div>
        </div>
      )}


      {isOwner && (
        <div className="composer">
          <div className="notice">
            <span className="grow">
              {walletConnected
                ? "this is your wall. reply to a note and its writer gets one more."
                : "this is your wall. reconnect to reply."}
            </span>
            {!walletConnected && (
              <button className="btn sm" onClick={onConnect}>
                reconnect
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="composer" style={{ paddingTop: 0 }}>
          <div className="notice">{error}</div>
        </div>
      )}

      <div className="posts">

        {posts.length === 0 ? (
          <div className="empty">
            <span className="glyph">·</span>
            nothing here yet.
            <br />
            <span className="hint">send the link to someone who has something to say.</span>
          </div>
        ) : (
          posts.map((p) => (
            <article className={`post${p.index === landed ? " landed" : ""}`} key={p.id}>
              <Sigil seed={p.id} size={40} />
              <div className="body">
                <div className="meta">
                  <span className="muted" style={{ fontSize: 13 }}>
                    {p.mode === 1 && p.tag ? `@${p.tag}` : "someone"}
                  </span>
                  {p.mode === 1 && (
                    <span className="chip" style={{ marginLeft: 6 }}>
                      self-declared
                    </span>
                  )}
                  {p.ts ? <span className="when">· {timeAgo(p.ts)}</span> : null}
                </div>
                {p.deleted ? (
                  <div className="text muted" style={{ fontStyle: "italic" }}>
                    withdrawn by its author
                  </div>
                ) : p.long && !p.text ? (
                  <div className="text muted" style={{ fontStyle: "italic" }}>
                    this long note could not be read from the chain right now
                  </div>
                ) : (
                  <div className="text">{p.text}</div>
                )}

                {walletConnected && !!p.nonce && isMine(handle, p.id, p.nonce) && !p.deleted && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    style={{ marginTop: 10 }}
                    disabled={busy}
                    onClick={async () => {
                      if (!window.confirm("Withdraw this note? The text stays on chain, but walls and feeds stop showing it.")) return;
                      setBusy(true);
                      setError(null);
                      try {
                        const err = await onWithdraw(p.id, p.nonce!);
                        if (err) setError(err);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    withdraw
                  </button>
                )}

                {p.replied && (
                  <div className="reply">
                    <span className="who">
                      <span className={`at${handleVerified ? " verified" : ""}`}>@{page.display}</span> replied
                    </span>
                    <span className="text">{p.replyText}</span>
                  </div>
                )}

                {walletConnected && !p.replied && replyTo !== p.id && (
                  <button
                    className="btn ghost sm"
                    style={{ marginTop: 10, paddingLeft: 0 }}
                    onClick={() => {
                      setReplyTo(p.id);
                      setReplyText("");
                      setReplyLong(false);
                    }}
                  >
                    reply ↗
                  </button>
                )}

                {walletConnected && replyTo === p.id && (
                  <div style={{ marginTop: 12 }} className="stack">
                    <textarea
                      className="textarea"
                      style={{ minHeight: 64 }}
                      placeholder="answer them."
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      autoFocus
                    />
                    {(() => {
                      const bytes = new TextEncoder().encode(replyText).length;
                      const needsLong = bytes > 31;
                      const limit = replyLong || needsLong ? 992 : 31;
                      return (
                        <div className="note-mode" role="group" aria-label="reply size">
                          <button
                            type="button"
                            className={`mode-btn${!(replyLong || needsLong) ? " active" : ""}`}
                            disabled={needsLong}
                            onClick={() => setReplyLong(false)}
                          >
                            short <span>31 bytes</span>
                          </button>
                          <button
                            type="button"
                            className={`mode-btn${replyLong || needsLong ? " active" : ""}`}
                            onClick={() => setReplyLong(true)}
                          >
                            long <span>992 bytes</span>
                          </button>
                          <span className={`mode-note${bytes > limit ? " over" : ""}`}>
                            {bytes}/{limit} bytes
                          </span>
                        </div>
                      );
                    })()}
                    <div className="row">
                      <button
                        className="btn ghost sm"
                        onClick={() => {
                          setReplyTo(null);
                          setReplyText("");
                          setReplyLong(false);
                        }}
                      >
                        cancel
                      </button>
                      <span className="grow" />
                      <button
                        className={`btn primary sm ${busy ? "sealing" : ""}`}
                        disabled={busy || !replyText.trim()}
                        onClick={() => submitReply(p.id)}
                      >
                        {busy ? (
                          <>
                            <span className="brick-spin" aria-hidden="true" />
                            sealing…
                          </>
                        ) : (
                          "reply"
                        )}
                      </button>
                    </div>
                    {busy && (
                      <p className="seal-line" role="status" aria-live="polite">
                        <span className="seal-bar" aria-hidden="true" />
                        <span>
                          proving on your device · {replyElapsed}s
                          {replyElapsed > 20 ? ", the proof is the slow part" : ""}
                        </span>
                      </p>
                    )}
                  </div>
                )}
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  );
}