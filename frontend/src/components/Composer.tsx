import { useEffect, useState } from "react";

const SHORT_LIMIT = 31;
const LONG_LIMIT = 992;

type Identity = { mode: 0 | 1; tag?: string };

type Props = {
  mode: "ready" | "bonus";
  ownerName: string;
  ownerVerified?: boolean;
  busy?: boolean;
  onSend: (text: string, identity: Identity, long: boolean) => void;
};

export function Composer({ mode, ownerName, ownerVerified, busy, onSend }: Props) {
  const [text, setText] = useState("");
  // Short is the default: one field, the cheaper note. Long is opt-in, and automatic
  // once the text cannot fit in 31 bytes.
  const [long, setLong] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!busy) {
      setElapsed(0);
      return;
    }
    const started = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(id);
  }, [busy]);

  const bytes = new TextEncoder().encode(text).length;
  const needsLong = bytes > SHORT_LIMIT;
  useEffect(() => {
    if (needsLong) setLong(true);
  }, [needsLong]);

  const effectiveLong = long || needsLong;
  const limit = effectiveLong ? LONG_LIMIT : SHORT_LIMIT;
  const ready = text.trim().length > 0 && bytes > 0 && bytes <= limit;
  const canSend = ready;

  function send() {
    if (!canSend) return;
    // Always anonymous: the author is never recorded, and the wallet never attaches one.
    onSend(text.trim(), { mode: 0 }, effectiveLong);
    setText("");
  }

  return (
    <div className="composer">
      {mode === "bonus" && (
        <div className="notice good" style={{ marginBottom: 12 }}>
          <span className={`at${ownerVerified ? " verified" : ""}`}>@{ownerName}</span> replied to you, so you can write again.
        </div>
      )}
      <div className="field">
        <label htmlFor="note">
          write on <span className={`at${ownerVerified ? " verified" : ""}`}>@{ownerName}</span>&rsquo;s wall{" "}
          <span className="muted">. they won&rsquo;t know it was you</span>
        </label>
        <textarea
          id="note"
          className="textarea"
          placeholder="say the thing."
          value={text}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") send();
          }}
        />
      </div>

      <div className="note-mode" role="group" aria-label="note size">
        <button
          type="button"
          className={`mode-btn${!effectiveLong ? " active" : ""}`}
          aria-pressed={!effectiveLong}
          disabled={needsLong}
          onClick={() => setLong(false)}
        >
          short <span>31 bytes</span>
        </button>
        <button
          type="button"
          className={`mode-btn${effectiveLong ? " active" : ""}`}
          aria-pressed={effectiveLong}
          onClick={() => setLong(true)}
        >
          long <span>992 bytes</span>
        </button>
        {needsLong && <span className="mode-note">over 31 bytes, long is automatic</span>}
      </div>

      <div className="row">
        <span className={`counter ${bytes > limit ? "over" : ""}`}>
          {bytes}/{limit} bytes
        </span>
        <span className="spacer grow" />
        <span className="hint" style={{ marginRight: 8 }}>
          <span className="kbd">⌘</span> <span className="kbd">↵</span>
        </span>
        <button
          type="button"
          className={`btn primary ${busy ? "sealing" : ""}`}
          disabled={!canSend || busy}
          onClick={send}
        >
          {busy ? (
            <>
              <span className="brick-spin" aria-hidden="true" />
              sealing…
            </>
          ) : (
            "leave it"
          )}
        </button>
      </div>

      {busy && (
        <p className="seal-line" role="status" aria-live="polite">
          <span className="seal-bar" aria-hidden="true" />
          <span>
            proving on your device · {elapsed}s
            {elapsed > 20 ? ", the proof is the slow part, not the network" : ""}
          </span>
        </p>
      )}
    </div>
  );
}
