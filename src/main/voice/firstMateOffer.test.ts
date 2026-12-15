import { afterEach, expect, it, vi } from "vitest";
import { firstMateOffer } from "./liveSession";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("uses Realtime VAD and transcription with autonomous responses off", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response("v=0 answer"));
  vi.stubGlobal("fetch", fetch);
  expect(await firstMateOffer("v=0 offer")).toEqual({ error: "key" });
  expect(fetch).not.toHaveBeenCalled();
  expect(await firstMateOffer("v=0 offer", "placeholder")).toEqual({ sdp: "v=0 answer" });
  const request = fetch.mock.calls[0];
  if (!request) throw Error("Expected offer");
  const [url, init] = request;
  expect(url).toBe("https://api.openai.com/v1/realtime/calls");
  expect(init).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer placeholder" },
  });
  const body = init.body as FormData;
  expect(body.get("sdp")).toBe("v=0 offer");
  expect(JSON.parse(String(body.get("session")))).toMatchObject({
    type: "realtime",
    model: "gpt-realtime-2.1-mini",
    audio: {
      input: {
        transcription: { model: "gpt-transcribe" },
        turn_detection: { type: "semantic_vad", create_response: false, interrupt_response: true },
      },
    },
  });
});

it("fails without falling back to an independent chatbot", async () => {
  const fetch = vi.fn(async () => new Response("provider detail", { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  expect(await firstMateOffer("v=0 offer", "placeholder")).toEqual({ error: "key" });
  expect(fetch).toHaveBeenCalledOnce();
});
