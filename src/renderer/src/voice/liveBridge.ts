import type { FmEvent } from "@shared/events";
import type { LiveBridge, LiveUpdate } from "./liveCall";

type Request = { id: string; text: string };
type Fragment = { text: string; start: number; end: number };
export type LiveFeedback = "sending" | "received" | "failed" | "missing";
export type LiveHost = {
  // Capture the destination when the model delegates. A project switch while
  // final captions arrive must not silently redirect a request.
  target: () => (words: string) => Promise<{ ok: true }> | undefined;
  onEvent: (listen: (event: FmEvent) => void) => () => void;
  taskAsks: (task: string) => Promise<readonly { id: string }[]>;
  feedback: (state: LiveFeedback, text: string) => void;
  project: (name: (value: string | null) => void) => () => void;
};

// Bound each context injection well below Live's 500-token limit even for
// non-Latin text. The full reply and any decision stay in the app.
function excerpt(text: string, limit = 128) {
  let result = "";
  for (const character of text) {
    if (result.length + character.length > limit) return `${result}…`;
    result += character;
  }
  return result;
}

/** One call's client delegations. The model chooses when to involve the
 * first mate. Only microphone text goes through the captain's message path. */
export function liveBridge(update: LiveUpdate, host: LiveHost, direct = false): LiveBridge {
  let closed = false;
  let fragments: Fragment[] = [];
  let speakerBoundary = -1;
  let lastSpeaker: "user" | "assistant" | undefined;
  let consumed = -1;
  const seen = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const pending = new Set<Request>();
  const asks = new Map<string, string>();
  const reported = new Set<string>();
  const receipts = new Set<string>();

  function later(fn: () => void, delay: number) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!closed) fn();
    }, delay);
    timers.add(timer);
  }

  function report(id: string, facts: object) {
    if (!closed) update("commentary", id, JSON.stringify(facts));
  }

  async function task(
    event: Extract<FmEvent, { type: "task_started" | "task_report" | "task_finished" }>,
  ) {
    if (!asks.size) return;
    // A busy studio may have unrelated jobs. Check the task's actual ask
    // links before disclosing even its title to the voice session.
    const links = await host.taskAsks(event.taskId);
    if (closed) return;
    const id = links.map((link) => asks.get(link.id)).find(Boolean);
    if (!id) return;
    const key = JSON.stringify([
      event.taskId,
      event.type,
      event.type === "task_report" ? event.summary : null,
    ]);
    if (
      reported.has(key) ||
      (event.type === "task_started" &&
        reported.has(JSON.stringify([event.taskId, "task_finished", null])))
    )
      return;
    reported.add(key);
    report(id, {
      event: event.type,
      title: excerpt(event.title ?? "", 65),
      ...(event.type === "task_finished" ? { status: event.status } : {}),
      ...(event.type === "task_report" && event.summary
        ? { summary: excerpt(event.summary, 60) }
        : {}),
    });
  }

  const unsubscribe = host.onEvent((event) => {
    if (closed) return;
    if (event.type === "user_turn" && event.askId && !event.through && !event.files) {
      // inf:converse acknowledges saving with ok. Its user_turn receipt
      // supplies the actual id, even when two messages are still in flight.
      const request = [...pending].find((item) => item.text === event.text);
      if (!request || asks.has(event.askId)) return;
      pending.delete(request);
      asks.set(event.askId, request.id);
      receipts.add(request.id);
      host.feedback("received", request.text);
      update("thinking", request.id, JSON.stringify({ firstMate: "received" }));
    } else if (event.type === "firstmate_reply" && event.askId) {
      const id = asks.get(event.askId);
      if (!id) return;
      const state = event.withdrawn
        ? "withdrawn"
        : event.problem
          ? "problem"
          : (event.eligibility ?? "reply");
      const key = JSON.stringify([event.askId, state, event.text]);
      if (reported.has(key)) return;
      reported.add(key);
      if (event.withdrawn) asks.delete(event.askId);
      report(id, {
        firstMate: state,
        reply: direct ? excerpt(event.words ?? event.text, 1500) : excerpt(event.text),
      });
    } else if (
      event.type === "task_started" ||
      event.type === "task_report" ||
      event.type === "task_finished"
    ) {
      void task(event).catch(() => {
        /* A task unavailable on this view stays private. */
      });
    }
  });

  let lastProject: string | null | undefined;
  const unwatch = direct
    ? () => {}
    : host.project((name) => {
        if (closed || name === lastProject) return;
        lastProject = name;
        update("thinking", null, JSON.stringify({ focusedProject: name ? excerpt(name) : null }));
      });

  function refuse(request: Request, reason: "failed" | "missing") {
    if (closed || receipts.has(request.id)) return;
    pending.delete(request);
    host.feedback(reason, request.text);
    report(request.id, {
      firstMate:
        reason === "missing"
          ? "no_fresh_speech_ask_to_repeat"
          : "delivery_unconfirmed_check_app_before_retry",
    });
  }

  function send(request: Request, deliver: ReturnType<LiveHost["target"]>) {
    const { id, text } = request;
    if (!text) return refuse(request, "missing");
    pending.add(request);
    host.feedback("sending", text);
    try {
      const sent = deliver(text);
      if (!sent) return refuse(request, "failed");
      void sent.then(
        () => {
          if (closed || receipts.has(id) || !pending.has(request)) return;
          // A paired home may deliver its push just after the response.
          host.feedback("received", text);
          update("thinking", id, JSON.stringify({ firstMate: "received" }));
          later(() => pending.delete(request), 3000);
        },
        () => refuse(request, "failed"),
      );
      later(() => {
        if (pending.has(request)) refuse(request, "failed");
      }, 30000);
    } catch {
      refuse(request, "failed");
    }
  }

  return {
    // Direct speech uses the provider's completed turn, not a separate
    // delegation event or the model's interpretation of a transcript.
    begin(id) {
      const deliver = host.target();
      return (text) => {
        if (closed || seen.has(id)) return;
        seen.add(id);
        send({ id, text: text.trim() }, deliver);
      };
    },
    fragment(speaker, text, start, end) {
      if (closed || end < start || start < 0) return;
      if (speaker === "assistant") {
        // A prior exchange must not ride the next request. Use the start
        // of output so the user's interruption is still heard.
        if (lastSpeaker !== "assistant") speakerBoundary = Math.max(speakerBoundary, start);
        lastSpeaker = speaker;
        return;
      }
      lastSpeaker = speaker;
      if (end > consumed) fragments.push({ text, start, end });
    },
    delegate(id, offset) {
      if (closed || seen.has(id)) return;
      seen.add(id);
      const deliver = host.target();
      const boundary = speakerBoundary;
      // The signal contains only an offset, not arguments. Allow late ASR
      // fragments, then consume this slice exactly once. Never queue retries.
      later(() => {
        const slice = fragments
          .filter((item) => item.start <= offset && item.end > Math.max(consumed, boundary))
          .sort((a, b) => a.start - b.start);
        const text = slice
          .map((item) => item.text)
          .join("")
          .trim();
        consumed = slice.reduce(
          (time, item) => Math.max(time, item.end),
          Math.max(consumed, offset),
        );
        fragments = fragments.filter((item) => item.start > offset);
        const request = { id, text };
        send(request, deliver);
      }, 550);
    },
    dispose() {
      closed = true;
      unsubscribe();
      unwatch();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      pending.clear();
      asks.clear();
      fragments = [];
    },
  };
}
