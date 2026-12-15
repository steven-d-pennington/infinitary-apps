import type { FmEvent } from "@shared/events";
import { afterEach, expect, it, vi } from "vitest";
import { firstMateCall } from "./firstMateCall";
import { liveBridge } from "./liveBridge";

function setup() {
  vi.useFakeTimers();
  const send = vi.fn(async (_text: string) => ({ ok: true as const }));
  const write = vi.fn();
  const caption = vi.fn();
  const failed = vi.fn();
  const feedback = vi.fn();
  const off = vi.fn();
  let receiveEvent: (event: FmEvent) => void = () => {};
  let project = "A";
  const call = firstMateCall(
    (update) =>
      liveBridge(
        update,
        {
          feedback,
          taskAsks: async () => [],
          project: () => {
            throw Error("direct mode does not share project names");
          },
          onEvent: (listen) => {
            receiveEvent = listen;
            return off;
          },
          target: () => {
            const captured = project;
            return (text) => (captured === project ? send(text) : undefined);
          },
        },
        true,
      ),
    write,
    caption,
    failed,
  );
  const emit = (type: string, item_id: string, transcript?: string) =>
    call.receive({ type, item_id, transcript });
  const start = (id: string) => emit("input_audio_buffer.speech_started", id);
  const final = (id: string, text: string) =>
    emit("conversation.item.input_audio_transcription.completed", id, text);
  return {
    call,
    send,
    write,
    caption,
    failed,
    feedback,
    off,
    receiveEvent,
    start,
    final,
    emit,
    change: () => {
      project = "B";
    },
  };
}
afterEach(() => {
  vi.useRealTimers();
});

it("sends a completed question without delegation and speaks only the matching first mate answer", () => {
  const { call, send, write, receiveEvent, start, final, emit, caption } = setup();
  const text = "Where does the login fix stand?";
  start("q");
  emit("conversation.item.input_audio_transcription.delta", "q", "Where");
  emit("session.delegation.created", "unrelated");
  expect(send).not.toHaveBeenCalled();
  final("q", text);
  final("q", text);
  expect(send.mock.calls).toEqual([[text]]);
  receiveEvent({ type: "user_turn", text, askId: "q1" });
  receiveEvent({ type: "firstmate_reply", askId: "different", text: "other chat" });
  expect(write).not.toHaveBeenCalled();
  const reply = "It is waiting for the browser check.";
  receiveEvent({ type: "firstmate_reply", askId: "q1", text: "Status", words: reply });
  expect(write).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "response.create",
      response: expect.objectContaining({
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: reply }] }],
      }),
    }),
  );
  expect(JSON.stringify(write.mock.calls)).not.toContain(text);
  emit("response.output_audio_transcript.done", "r", reply);
  expect(caption.mock.calls).toEqual([
    ["user", text],
    ["assistant", reply],
  ]);
  expect(send).toHaveBeenCalledTimes(1);
  call.dispose();
});

it("keeps the order of speech when final transcriptions arrive out of order", () => {
  const { call, send, start, final } = setup();
  start("a");
  start("b");
  final("b", "Second");
  expect(send).not.toHaveBeenCalled();
  final("a", "First");
  expect(send.mock.calls).toEqual([["First"], ["Second"]]);
  call.dispose();
});

it("rejects a changed target, empty transcription and late results after hang-up", () => {
  const { call, send, start, final, change, feedback, off } = setup();
  start("a");
  change();
  final("a", "Update that one");
  expect(feedback).toHaveBeenCalledWith("failed", "Update that one");
  final("b", "  ");
  expect(feedback).toHaveBeenCalledWith("missing", "");
  start("c");
  call.dispose();
  final("c", "late");
  expect(send).not.toHaveBeenCalled();
  expect(off).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not speak over the user and releases queued speech on completion", () => {
  const { call, final, start, receiveEvent, write, failed } = setup();
  final("a", "Check status");
  receiveEvent({ type: "user_turn", text: "Check status", askId: "first" });
  start("b");
  receiveEvent({ type: "firstmate_reply", askId: "first", text: "Waiting" });
  expect(write).not.toHaveBeenCalled();
  final("b", "Which one?");
  expect(write).toHaveBeenCalledOnce();
  receiveEvent({ type: "user_turn", text: "Which one?", askId: "second" });
  receiveEvent({ type: "firstmate_reply", askId: "second", text: "Build twelve" });
  expect(write).toHaveBeenCalledOnce();
  call.receive({ type: "response.done", response: { status: "failed" } });
  expect(failed).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledTimes(2);
  call.dispose();
});
