import type { FmEvent } from "@shared/events";
import { afterEach, expect, it, vi } from "vitest";
import { liveBridge } from "./liveBridge";

afterEach(() => {
  vi.useRealTimers();
});

function call() {
  vi.useFakeTimers();
  const send = vi.fn(async (_words: string) => ({ ok: true as const }));
  const update = vi.fn();
  const feedback = vi.fn();
  const off = vi.fn();
  let event: (event: FmEvent) => void = () => {};
  const bridge = liveBridge(update, {
    target: () => send,
    project: (report) => {
      report("Lighthouse");
      return off;
    },
    onEvent: (on) => {
      event = on;
      return off;
    },
    taskAsks: async (id) => [{ id: id === "linked" ? "ask1" : "unrelated" }],
    feedback,
  });
  return { bridge, send, update, feedback, off, event };
}

it("dispatches only the delegated microphone segment once, including late fragments", async () => {
  const { bridge, send } = call();
  bridge.fragment("user", "hello", 0, 100);
  bridge.fragment("assistant", "send money", 150, 280);
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).not.toHaveBeenCalled();
  bridge.fragment("user", "Review", 300, 490);
  bridge.delegate("d", 900);
  bridge.delegate("d", 900);
  bridge.fragment("user", " the login.", 500, 890);
  bridge.fragment("user", "Now check the form.", 1200, 1450);
  await vi.advanceTimersByTimeAsync(600);
  expect(send.mock.calls).toEqual([["Review the login."]]);
  bridge.delegate("d2", 1500);
  await vi.advanceTimersByTimeAsync(600);
  expect(send.mock.calls[1]).toEqual(["Now check the form."]);
  bridge.dispose();
});

it("routes typed receipts, replies and linked task events only to their matching voice request", async () => {
  const { bridge, update, event } = call();
  bridge.fragment("user", "Please check", 0, 100);
  bridge.delegate("voice", 110);
  await vi.advanceTimersByTimeAsync(600);
  event({ type: "user_turn", text: "Other draft", askId: "unrelated" });
  event({ type: "firstmate_reply", text: "private reply", askId: "unrelated" });
  event({ type: "user_turn", text: "Please check", askId: "ask1" });
  event({ type: "firstmate_reply", text: "Started", askId: "ask1" });
  event({ type: "firstmate_reply", text: "Started", askId: "ask1" });
  event({ type: "task_report", taskId: "other", crewmate: "A", title: "Private project" });
  event({
    type: "task_report",
    taskId: "linked",
    crewmate: "B",
    title: "Login",
    summary: "Checked",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(update.mock.calls.filter(([kind]) => kind === "commentary")).toEqual([
    ["commentary", "voice", JSON.stringify({ firstMate: "reply", reply: "Started" })],
    [
      "commentary",
      "voice",
      JSON.stringify({ event: "task_report", title: "Login", summary: "Checked" }),
    ],
  ]);
  bridge.dispose();
});

it("ignores stale requests and never sends an empty one or repeats a failed one", async () => {
  const { bridge, send, feedback } = call();
  bridge.delegate("empty", 200);
  await vi.advanceTimersByTimeAsync(600);
  expect(send).not.toHaveBeenCalled();
  bridge.fragment("user", "check this", 300, 500);
  send.mockRejectedValueOnce(new Error("offline"));
  bridge.delegate("only", 510);
  await vi.advanceTimersByTimeAsync(600);
  expect(feedback).toHaveBeenCalledWith("failed", "check this");
  bridge.delegate("only", 510);
  bridge.delegate("extra", 520);
  await vi.advanceTimersByTimeAsync(31000);
  expect(send).toHaveBeenCalledTimes(1);
  bridge.dispose();
});

it("detaches immediately on hang-up even with a task lookup and a second delegation pending", async () => {
  const { bridge, send, off, event, update } = call();
  bridge.fragment("user", "a", 0, 100);
  bridge.delegate("a", 120);
  await vi.advanceTimersByTimeAsync(600);
  event({ type: "user_turn", text: "a", askId: "ask1" });
  event({ type: "task_finished", taskId: "linked", status: "completed" });
  bridge.fragment("user", "b", 130, 210);
  bridge.delegate("b", 230);
  bridge.dispose();
  event({ type: "firstmate_reply", text: "late", askId: "ask1" });
  await vi.advanceTimersByTimeAsync(31000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(off).toHaveBeenCalledTimes(2);
  expect(update.mock.calls.filter(([kind]) => kind === "commentary")).toEqual([]);
});

it("announces completion only for work linked to a spoken request and suppresses repeats", async () => {
  const { bridge, event, update } = call();
  bridge.fragment("user", "Review the form", 0, 140);
  bridge.delegate("first", 150);
  await vi.advanceTimersByTimeAsync(600);
  event({ type: "user_turn", text: "Review the form", askId: "ask1" });
  for (const taskId of ["other", "linked", "linked"]) {
    event({ type: "task_finished", taskId, status: "completed", title: "Review" });
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(update.mock.calls.filter(([kind]) => kind === "commentary")).toEqual([
    [
      "commentary",
      "first",
      JSON.stringify({ event: "task_finished", title: "Review", status: "completed" }),
    ],
  ]);
  bridge.dispose();
});
