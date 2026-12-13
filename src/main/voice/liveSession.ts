import type { LiveAnswer } from "@shared/voice";

// A dedicated key for this run only. Capture it at startup before child
// processes (including crew shells) inherit the environment.
const key = process.env.INFINITARY_OPENAI_LIVE_KEY?.trim();
delete process.env.INFINITARY_OPENAI_LIVE_KEY;

export function liveReady(): boolean {
  return Boolean(key);
}

export function startLiveSession(sdp: string): Promise<LiveAnswer> {
  return exchangeOffer(sdp, key);
}

/** Only the SDP answer or a closed set of failures crosses the window boundary. */
export async function exchangeOffer(sdp: string, apiKey?: string): Promise<LiveAnswer> {
  if (!apiKey) return { error: "key" };
  try {
    const result = await fetch("https://api.openai.com/v1/live/sessions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      // i18n-exempt: HTTP authorization scheme
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        session: {
          model: "gpt-live-1.1",
          instructions:
            // i18n-exempt: instructions to the voice model
            "You are an AI voice partner in Infinitary. Speak briefly in the user's language. Help them think through a task for their first mate. You cannot see their workspace or run tasks. If asked to act, explain that they can end the call, add their words to the draft and send it to their first mate. Never claim to have sent anything.",
          delegation: { type: "client" },
        },
        transport: { type: "webrtc", sdp },
      }),
    });
    if (result.status === 401 || result.status === 403) return { error: "key" };
    if (result.ok) {
      const answer = (await result.json())?.transport?.sdp;
      if (typeof answer === "string" && answer.startsWith("v=0") && answer.length <= 65536)
        return { sdp: answer };
    }
  } catch {
    // No raw provider errors, headers or session descriptions in logs or UI.
  }
  return { error: "connection" };
}
