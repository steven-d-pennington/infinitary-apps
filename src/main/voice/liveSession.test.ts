import { afterEach, expect, it, vi } from "vitest";
import { exchangeOffer } from "./liveSession";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps credentials and the provider response in the host", async () => {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) =>
    Response.json({ transport: { sdp: "v=0 answer" }, session: { id: "private" } }),
  );
  vi.stubGlobal("fetch", fetch);
  expect(await exchangeOffer("v=0")).toEqual({ error: "key" });
  expect(fetch).not.toHaveBeenCalled();
  expect(await exchangeOffer("v=0 offer", "test-only")).toEqual({ sdp: "v=0 answer" });
  const request = fetch.mock.calls[0];
  if (!request) throw new Error("Missing offer");
  const [url, opts] = request;
  expect(url).toBe("https://api.openai.com/v1/live/sessions");
  expect(opts).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer test-only" },
  });
  expect(JSON.parse(String(opts.body))).toMatchObject({
    session: { model: "gpt-live-1.1", delegation: { type: "client" } },
    transport: { type: "webrtc", sdp: "v=0 offer" },
  });
});

it.each([401, 403, 429, 500, 200])(
  "does not retry or return a provider error or malformed answer (%i)",
  async (status) => {
    const fetch = vi.fn(async () => Response.json({ message: "sensitive" }, { status }));
    vi.stubGlobal("fetch", fetch);
    expect(await exchangeOffer("v=0", "test")).toEqual({
      error: status === 401 || status === 403 ? "key" : "connection",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
