import { afterEach, expect, it, vi } from "vitest";
import { connectLive } from "./liveCall";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  vi.useFakeTimers();
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal(
    "Audio",
    class {
      pause() {}
    },
  );
  const channel = {
    readyState: "open",
    send: vi.fn(),
    close: vi.fn(),
    onmessage: (_e: { data: string }) => {},
  };
  const remote = vi.fn();
  const close = vi.fn();
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      iceGatheringState = "complete";
      localDescription = { sdp: "v=0 offer" };
      addTrack() {}
      createDataChannel() {
        return channel;
      }
      async createOffer() {
        return this.localDescription;
      }
      async setLocalDescription() {}
      setRemoteDescription = remote;
      close = close;
    },
  );
  const events = { words: vi.fn(), phase: vi.fn() };
  const exchange = vi.fn(async (_sdp: string) => ({ sdp: "v=0 answer" }));
  const emit = (type: string, delta = "") =>
    channel.onmessage({ data: JSON.stringify({ type, delta }) });
  return { emit, track, stream, channel, remote, close, events, exchange, getUserMedia };
}

it("waits for session.started, separates callers, and stops the mic while final captions drain", async () => {
  const { events, exchange, emit, remote, channel, track, close } = setup();
  const stop = connectLive(exchange, events);
  await vi.advanceTimersByTimeAsync(0);
  expect(remote).toHaveBeenCalledWith({ type: "answer", sdp: "v=0 answer" });
  expect(events.phase).not.toHaveBeenCalled();
  emit("session.started");
  expect(events.phase).toHaveBeenCalledWith("live");
  emit("session.input_transcript.delta", "one");
  emit("session.output_transcript.delta", "two");
  stop();
  expect(track.stop).toHaveBeenCalled();
  expect(channel.send).toHaveBeenCalledWith(JSON.stringify({ type: "session.close" }));
  expect(close).not.toHaveBeenCalled();
  emit("session.input_transcript.delta", " three");
  emit("session.closed");
  emit("session.input_transcript.delta", "late");
  expect(events.words.mock.calls).toEqual([
    ["user", "one"],
    ["assistant", "two"],
    ["user", " three"],
  ]);
  expect(close).toHaveBeenCalledTimes(1);
  expect(events.phase).toHaveBeenLastCalledWith("ended");
});

it("releases a late microphone grant without creating a paid session", async () => {
  const { events, exchange, track } = setup();
  connectLive(exchange, events)();
  await vi.advanceTimersByTimeAsync(0);
  expect(track.stop).toHaveBeenCalled();
  expect(exchange).not.toHaveBeenCalled();
});

it("ignores an answer arriving after cancel", async () => {
  const { events, exchange, remote, close } = setup();
  let answer: ((value: { sdp: string }) => void) | undefined;
  const promise = new Promise<{ sdp: string }>((resolve) => {
    answer = resolve;
  });
  exchange.mockReturnValue(promise);
  const stop = connectLive(exchange, events);
  await vi.advanceTimersByTimeAsync(0);
  expect(exchange).toHaveBeenCalled();
  stop();
  answer?.({ sdp: "v=0 late" });
  await vi.advanceTimersByTimeAsync(0);
  expect(remote).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it("stops after a missing handshake and does not reconnect", async () => {
  const { events, exchange, track, close } = setup();
  connectLive(exchange, events);
  await vi.advanceTimersByTimeAsync(36000);
  expect(events.phase).toHaveBeenCalledWith("connection");
  expect(track.stop).toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  expect(exchange).toHaveBeenCalledTimes(1);
});

it("does not contact the service after a denied microphone request", async () => {
  const { events, exchange, getUserMedia } = setup();
  getUserMedia.mockRejectedValue(new Error("denied"));
  connectLive(exchange, events);
  await vi.advanceTimersByTimeAsync(0);
  expect(events.phase).toHaveBeenCalledWith("mic");
  expect(exchange).not.toHaveBeenCalled();
});
