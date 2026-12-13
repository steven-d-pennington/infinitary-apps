import * as m from "@shared/i18n/messages.generated";
import { useEffect, useRef, useState } from "react";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { IconButton } from "../design/core/IconButton";
import { connectLive, type LivePhase } from "../voice/liveCall";
import { useShellStore } from "./store";

const MODEL = "GPT-Live 1.1";

export function LiveVoice() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <IconButton label={m.shellLiveTalk()} tone="accent" onClick={() => setOpen(true)}>
        <svg
          width="20"
          height="20"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M2 9v2m4-6v10m4-13v16m4-12v8m4-6v4" />
        </svg>
      </IconButton>
      {open && <LiveDialog close={close} />}
    </>
  );
}

function LiveDialog({ close }: { close: () => void }) {
  const [phase, setPhase] = useState<LivePhase | "check" | "ready">("check");
  const [user, setUser] = useState("");
  const [assistant, setAssistant] = useState("");
  const stop = useRef<(() => void) | null>(null);
  const add = useShellStore((s) => s.addLiveWords);

  useEffect(() => {
    let active = true;
    useShellStore.setState({ liveVoiceOpen: true });
    void window.infinitary.voice.liveReady().then(
      (ready) => {
        if (active) setPhase(ready ? "ready" : "key");
      },
      () => {
        if (active) setPhase("connection");
      },
    );
    const leave = () => stop.current?.();
    const hidden = () => {
      if (document.hidden) leave();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
      stop.current?.();
      useShellStore.setState({ liveVoiceOpen: false });
    };
  }, []);

  function start() {
    if (phase !== "ready" || stop.current) return;
    setPhase("connecting");
    stop.current = connectLive(window.infinitary.voice.liveOffer, {
      phase: setPhase,
      words: (speaker, delta) =>
        (speaker === "user" ? setUser : setAssistant)((text) => text + delta),
    });
  }

  const before = phase === "ready" || phase === "check";
  const active = phase === "connecting" || phase === "live" || phase === "closing";
  const status = {
    check: "",
    ready: "",
    connecting: m.integrationsSlackSetupConnecting(),
    live: m.shellLiveListening(),
    closing: m.shellLastTurnWorking(),
    ended: m.shellLiveEnded(),
    mic: m.shellVoiceMicUnavailable(),
    connection: m.shellLiveError(),
    key: m.shellLiveKey(),
  }[phase];
  const canAdd = !active && !!user.trim();

  return (
    <ConsentDialog
      title={MODEL}
      facts={before ? [[m.shellConversationHeading(), m.shellLiveConsent()]] : []}
      act={
        before
          ? m.shellLiveStart()
          : active
            ? m.shellLiveEnd()
            : canAdd
              ? m.shellLiveAdd()
              : m.shellVoiceClose()
      }
      actDisabled={phase === "check" || phase === "closing"}
      dismissLabel={before ? m.uiConsentNotNow() : m.shellVoiceClose()}
      hideDismiss={!before && !canAdd}
      onClose={close}
      onAct={() => {
        if (before) return start();
        if (active) return stop.current?.();
        if (canAdd) add(user);
        close();
      }}
    >
      {!!status && (
        <div
          role="status"
          style={{
            color: phase === "live" ? "var(--accent)" : "var(--fg-1)",
            overflowWrap: "anywhere",
          }}
        >
          {status}
        </div>
      )}
      {user && <Caption label={m.planStepYou()} text={user} />}
      {assistant && <Caption label={MODEL} text={assistant} />}
    </ConsentDialog>
  );
}

function Caption({ label, text }: { label: string; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && text) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <div style={{ fontSize: "var(--text-sm)", lineHeight: "var(--leading-body)" }}>
      <div style={{ color: "var(--fg-3)" }}>{label}</div>
      <div
        ref={ref}
        style={{
          maxHeight: "16vh",
          overflowY: "auto",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          userSelect: "text",
          color: "var(--fg-1)",
        }}
      >
        {text}
      </div>
    </div>
  );
}
