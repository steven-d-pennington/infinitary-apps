import { afterEach, expect, it, vi } from "vitest";
import { messageTarget, sendLiveMessage } from "./composer";
import { projectFocus } from "./projectFocus";
import { useShellStore } from "./store";
import { picture, resetShell } from "./storeTestKit";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  projectFocus.pick(null);
  resetShell();
});

it("sends a voice task with the same project and task hints, leaving typed work untouched", async () => {
  const send = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("window", { infinitary: { conversation: { send } } });
  const draft = {
    inputText: "my unsent message",
    inputCaret: 2,
    attachments: [picture("1")],
    pastes: [{ text: "private", id: "p" }],
    replacing: "previous",
  };
  useShellStore.setState({
    ...draft,
    liveVoiceOpen: true,
    dictation: { enabled: true, key: "AltRight" },
    view: "home",
    firstRun: null,
    firstRunSettled: true,
  });
  projectFocus.pick("project1");
  const state = useShellStore.getState();
  const target = { ...messageTarget(state), taskId: "work", visibleCardId: "card" };
  await sendLiveMessage(state, "Check progress", target);
  expect(send).toHaveBeenCalledWith({
    text: "Check progress",
    focusedProjectId: "project1",
    visibleCardId: "card",
    taskId: "work",
  });
  expect(useShellStore.getState()).toMatchObject(draft);
});

it("never queues a voice message past a closed call or a connection gate", () => {
  const send = vi.fn();
  vi.stubGlobal("window", { infinitary: { conversation: { send } } });
  const state = {
    ...useShellStore.getState(),
    view: "home" as const,
    dictation: { enabled: true, key: "AltRight" as const },
    liveVoiceOpen: true,
  };
  const target = messageTarget(state);
  sendLiveMessage({ ...state, liveVoiceOpen: false }, "go", target);
  sendLiveMessage({ ...state, firstRunAsked: true, firstRunSettled: false }, "go", target);
  sendLiveMessage({ ...state, dictation: null }, "go", target);
  expect(send).not.toHaveBeenCalled();
});
