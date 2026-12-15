import * as m from "@shared/i18n/messages.generated";
import type { VoiceMode } from "@shared/voice";
import { useEffect, useRef, useState } from "react";
import { Button } from "../design/core/Button";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { IconButton } from "../design/core/IconButton";
import { type LiveFeedback, liveBridge } from "../voice/liveBridge";
import { connectLive, type LivePhase } from "../voice/liveCall";
import { messageTarget, sendLiveMessage } from "./composer";
import { projectFocus } from "./projectFocus";
import { useShellStore } from "./store";

const MODEL = "GPT-Live 1.1";

function Wave() {
  return (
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
  );
}

export function LiveButton() {
  return (
    <IconButton
      label={m.shellLiveTalk()}
      tone="accent"
      onClick={() => useShellStore.setState({ liveVoiceOpen: true })}
    >
      <Wave />
    </IconButton>
  );
}

function duration(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Consent is modal. The actual call is a row inside the composer so the
 * normal keyboard, stage, project picker, card actions and draft remain usable. */
export function LiveVoice() {
  const [mode, setMode] = useState<VoiceMode>("firstmate");
  const direct = mode === "firstmate";
  const [audioError, setAudioError] = useState(false);
  const [phase, setPhase] = useState<LivePhase | "check" | "ready">("check");
  const [seconds, setSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [captions, setCaptions] = useState<
    { id: string; speaker: "user" | "assistant"; text: string }[]
  >([]);
  const [feedback, setFeedback] = useState<LiveFeedback | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const mute = useRef<((value: boolean) => void) | null>(null);
  const history = useRef<HTMLDivElement>(null);
  const add = useShellStore((s) => s.addLiveWords);
  const close = () => useShellStore.setState({ liveVoiceOpen: false });

  useEffect(() => {
    let active = true;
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
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      active = false;
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
      leave();
    };
  }, []);
  useEffect(() => {
    if (phase !== "live") return;
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (expanded && captions.length && history.current)
      history.current.scrollTop = history.current.scrollHeight;
  }, [captions, expanded]);

  function start() {
    if (phase !== "ready" || stop.current) return;
    setPhase("connecting");
    stop.current = connectLive((sdp) => window.infinitary.voice.liveOffer(sdp, mode), {
      mode,
      playbackFailed: () => setAudioError(true),
      phase: setPhase,
      microphone: (control) => {
        mute.current = control;
      },
      words: (speaker, delta) => {
        const id = crypto.randomUUID();
        setCaptions((rows) => {
          const last = rows.at(-1);
          if (!direct && last?.speaker === speaker)
            return [...rows.slice(0, -1), { ...last, text: last.text + delta }];
          return [...rows, { id, speaker, text: delta }];
        });
      },
      bridge: (update) =>
        liveBridge(
          update,
          {
            target() {
              const dest = messageTarget(useShellStore.getState());
              return (words) => {
                const state = useShellStore.getState();
                if (
                  document.querySelector('[aria-modal="true"]') ||
                  JSON.stringify(messageTarget(state)) !== JSON.stringify(dest)
                )
                  return;
                const sent = sendLiveMessage(state, words, dest);
                if (sent) {
                  useShellStore.setState((s) => ({ submitted: s.submitted + 1 }));
                  state.markFirstTurn();
                }
                return sent;
              };
            },
            onEvent: (listen) => window.infinitary.events.on(listen),
            taskAsks: async (taskId) => (await window.infinitary.tasks.detail(taskId)).asks,
            feedback: setFeedback,
            project: (report) => {
              const read = () => {
                const { focus, projectNames } = projectFocus.state();
                report(focus ? (projectNames.get(focus) ?? null) : null);
              };
              const unwatch = projectFocus.subscribe(read);
              read();
              return unwatch;
            },
          },
          direct,
        ),
    });
  }

  if (phase === "check" || phase === "ready")
    return (
      <ConsentDialog
        title={m.shellLiveTalk()}
        facts={[
          [
            direct ? m.shellLiveFirstMate() : MODEL,
            direct ? m.shellLiveDirectConsent() : m.shellLiveConsent(),
          ],
        ]}
        act={m.shellLiveStart()}
        actDisabled={phase === "check"}
        onClose={close}
        onAct={start}
      >
        <fieldset
          aria-label={m.shellConversationHeading()}
          style={{
            display: "flex",
            gap: "var(--space-2)",
            flexWrap: "wrap",
            border: 0,
            margin: 0,
            padding: 0,
          }}
        >
          {(["firstmate", "live"] as const).map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              aria-pressed={mode === value}
              variant={mode === value ? "secondary" : "ghost"}
              style={
                mode === value
                  ? {
                      background: "var(--accent-dim)",
                      color: "var(--accent)",
                      borderColor: "var(--accent)",
                    }
                  : {}
              }
              onClick={() => setMode(value)}
            >
              {value === "firstmate" ? m.shellLiveFirstMate() : MODEL}
            </Button>
          ))}
        </fieldset>
      </ConsentDialog>
    );

  const active = phase === "connecting" || phase === "live" || phase === "closing";
  const status = {
    live: muted ? m.shellLiveMuted() : m.shellLiveListening(),
    connecting: m.integrationsSlackSetupConnecting(),
    closing: m.shellLastTurnWorking(),
    ended: m.shellLiveEnded(),
    mic: m.shellVoiceMicUnavailable(),
    key: m.shellLiveKey(),
    connection: m.shellLiveError(),
  }[phase];
  const notice =
    feedback &&
    {
      sending: m.shellLastTurnWorking(),
      received: m.shellLiveReceived(),
      failed: m.shellLiveFailed(),
      missing: m.shellLiveMissing(),
    }[feedback];
  const latest = captions.at(-1);
  const label = (speaker: string) =>
    speaker === "user" ? m.planStepYou() : direct ? m.shellLiveFirstMate() : MODEL;
  // Never offer a second send of a call that may already have started work.
  const draft =
    !direct && !active && !feedback
      ? captions
          .filter((c) => c.speaker === "user")
          .map((c) => c.text.trim())
          .join(" ")
      : "";
  return (
    <div
      data-live-call=""
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gap: "var(--space-1)",
        padding: "var(--space-2) var(--space-2)",
        borderBottom: "1px solid var(--line-1)",
        fontSize: "var(--text-sm)",
        color: "var(--fg-2)",
      }}
    >
      <div
        style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}
      >
        <span
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-2)",
            color: phase === "live" && !muted ? "var(--accent)" : "var(--fg-2)",
          }}
        >
          <Wave />
          <span role="status">
            {phase === "live" && direct ? <>{m.shellLiveFirstMate()} · </> : null}
            {status}
          </span>
        </span>
        {phase === "live" && (
          <span style={{ fontFamily: "var(--font-mono)" }}>{duration(seconds)}</span>
        )}
        <span style={{ flex: 1 }} />
        {phase === "live" && (
          <IconButton
            label={muted ? m.shellLiveUnmute() : m.shellLiveMute()}
            aria-pressed={muted}
            onClick={() => {
              mute.current?.(!muted);
              setMuted(!muted);
            }}
          >
            <svg
              viewBox="0 0 20 20"
              height="18"
              width="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="7" y="2" width="6" height="10" rx="3" />
              <path d="M4 9a6 6 0 0 0 12 0M10 15v3M7 18h6" />
              {muted && <path d="M2 2l16 16" />}
            </svg>
          </IconButton>
        )}
        {draft.trim() && (
          <Button
            size="sm"
            onClick={() => {
              add(draft);
              close();
            }}
          >
            {m.shellLiveAdd()}
          </Button>
        )}
        <Button
          size="sm"
          variant={active ? "danger" : "ghost"}
          disabled={phase === "closing"}
          onClick={() => (active ? stop.current?.() : close())}
        >
          {active ? m.shellLiveEnd() : m.shellVoiceClose()}
        </Button>
      </div>
      {audioError && <div role="status">{m.shellLiveAudioFailed()}</div>}
      {notice && (
        <div
          role="status"
          style={{
            color:
              feedback === "failed" || feedback === "missing" ? "var(--danger)" : "var(--fg-2)",
          }}
        >
          {notice}
        </div>
      )}
      {latest && (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          aria-label={m.shellConversationHeading()}
          onClick={() => setExpanded(!expanded)}
          style={{
            minWidth: 0,
            maxWidth: "100%",
            justifyContent: "start",
            padding: "var(--space-1)",
            fontWeight: 400,
          }}
        >
          <span style={{ color: "var(--fg-3)" }}>
            {expanded ? m.shellConversationHeading() : label(latest.speaker)}
          </span>
          <span
            dir="auto"
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              textAlign: "start",
            }}
          >
            {expanded ? "" : latest.text.slice(-110)}
          </span>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d={expanded ? "M2 4l4 4 4-4" : "M2 8l4-4 4 4"}
              fill="none"
              stroke="currentColor"
            />
          </svg>
        </Button>
      )}
      {expanded && (
        <div
          ref={history}
          style={{
            maxHeight: "16vh",
            overflowY: "auto",
            overflowWrap: "anywhere",
            userSelect: "text",
          }}
        >
          {captions.map((line) => (
            <div key={line.id} style={{ paddingBlock: "var(--space-1)" }}>
              <strong>{label(line.speaker)}</strong> {line.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
