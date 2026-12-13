import type { LiveAnswer } from "@shared/voice";

export type LivePhase = "connecting" | "live" | "closing" | "ended" | "key" | "connection" | "mic";
type CallEvents = {
  phase: (phase: LivePhase) => void;
  words: (speaker: "user" | "assistant", delta: string) => void;
};

/** One use only. A late permission grant or answer belongs to this call, never its successor. */
export function connectLive(
  exchange: (offer: string) => Promise<LiveAnswer>,
  events: CallEvents,
): () => void {
  let pc: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let stream: MediaStream | undefined;
  let audio: HTMLAudioElement | undefined;
  let phase: LivePhase = "connecting";
  let done = false;
  let deadline = setTimeout(() => finish("connection"), 35_000);
  const opening = () => !done && phase === "connecting";

  function silence() {
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (audio) {
      audio.pause();
      audio.srcObject = null;
    }
  }

  function finish(reason: LivePhase) {
    if (done) return;
    done = true;
    clearTimeout(deadline);
    silence();
    channel?.close();
    pc?.close();
    events.phase(reason);
  }

  function stop() {
    if (done || phase === "closing") return;
    if (phase !== "live" || channel?.readyState !== "open") return finish("ended");
    phase = "closing";
    events.phase(phase);
    silence();
    clearTimeout(deadline);
    // Drain final captions, but never hold a broken connection open indefinitely.
    deadline = setTimeout(() => finish("ended"), 5000);
    try {
      channel.send(JSON.stringify({ type: "session.close" }));
    } catch {
      finish("ended");
    }
  }

  function lost() {
    finish(phase === "closing" ? "ended" : "connection");
  }

  function receive({ data }: MessageEvent) {
    if (done) return;
    try {
      const event = JSON.parse(data);
      switch (event.type) {
        case "session.started":
          if (!opening()) return;
          clearTimeout(deadline);
          phase = "live";
          events.phase(phase);
          break;
        case "session.input_transcript.delta":
        case "session.output_transcript.delta":
          if (typeof event.delta === "string")
            events.words(
              event.type === "session.input_transcript.delta" ? "user" : "assistant",
              event.delta,
            );
          break;
        case "session.delegation.created":
          if (phase === "live" && typeof event.delegation?.id === "string")
            channel?.send(
              JSON.stringify({
                type: "session.commentary.append",
                event_id: crypto.randomUUID(),
                delegation_id: event.delegation.id,
                content:
                  // i18n-exempt: client delegation result for the voice model
                  "No task was sent. The user can add their words to the first mate's draft after the call and review before sending.",
              }),
            );
          break;
        case "session.closed":
          finish("ended");
          break;
        case "error":
          lost();
          break;
      }
    } catch {
      lost();
    }
  }

  async function open() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      return finish("mic");
    }
    if (!opening()) return silence();
    const peer = new RTCPeerConnection();
    pc = peer;
    const player = new Audio();
    audio = player;
    player.autoplay = true;
    peer.ontrack = ({ track }) => {
      if (done || phase === "closing") return;
      player.srcObject = new MediaStream([track]);
      void player.play().catch(lost);
    };
    peer.onconnectionstatechange = () => {
      if (["failed", "disconnected", "closed"].includes(peer.connectionState)) lost();
    };
    for (const track of stream.getAudioTracks()) {
      track.onended = lost;
      peer.addTrack(track, stream);
    }
    channel = peer.createDataChannel("oai-events");
    channel.onmessage = receive;
    channel.onerror = channel.onclose = lost;
    await peer.setLocalDescription(await peer.createOffer());
    if (!opening()) return;
    if (peer.iceGatheringState !== "complete") {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(reject, 10_000);
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState !== "complete") return;
          clearTimeout(timeout);
          resolve();
        };
      });
    }
    if (!opening()) return;
    const offer = peer.localDescription?.sdp;
    if (!offer) return lost();
    const answer = await exchange(offer);
    if (!opening()) return;
    if ("error" in answer) return finish(answer.error);
    await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
  }

  void open().catch(lost);
  return stop;
}
