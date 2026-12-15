import type { LiveAnswer, VoiceMode } from "@shared/voice";
import { firstMateCall } from "./firstMateCall";

export type LivePhase = "connecting" | "live" | "closing" | "ended" | "key" | "connection" | "mic";
export type LiveUpdate = (
  kind: "thinking" | "commentary",
  id: string | null,
  content: string,
) => void;
export type LiveBridge = {
  begin: (id: string) => (words: string) => void;
  fragment: (speaker: "user" | "assistant", text: string, start: number, end: number) => void;
  delegate: (id: string, offset: number) => void;
  dispose: () => void;
};

type CallEvents = {
  mode?: VoiceMode;
  playbackFailed?: () => void;
  microphone?: (mute: (value: boolean) => void) => void;
  bridge?: (update: LiveUpdate) => LiveBridge;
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
  let bridge: LiveBridge | undefined;
  let direct: ReturnType<typeof firstMateCall> | undefined;

  const update: LiveUpdate = (kind, id, content) => {
    if (done || phase !== "live" || channel?.readyState !== "open") return;
    try {
      channel.send(
        JSON.stringify({
          type: `session.${kind}.append`,
          event_id: crypto.randomUUID(),
          delegation_id: id,
          content,
        }),
      );
    } catch {
      lost();
    }
  };

  function detach() {
    direct?.dispose();
    direct = undefined;
    bridge?.dispose();
    bridge = undefined;
  }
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
    detach();
    clearTimeout(deadline);
    silence();
    channel?.close();
    pc?.close();
    events.phase(reason);
  }

  function stop() {
    if (done || phase === "closing") return;
    if (events.mode === "firstmate" || phase !== "live" || channel?.readyState !== "open")
      return finish("ended");
    phase = "closing";
    detach();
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
      if (events.mode === "firstmate") {
        if (event.type === "error") return lost();
        if (event.type === "session.created" && opening()) {
          if (
            !events.bridge ||
            event.session?.audio?.input?.turn_detection?.create_response !== false
          )
            return lost();
          clearTimeout(deadline);
          phase = "live";
          direct = firstMateCall(
            events.bridge,
            (command) => {
              if (done || phase !== "live") return;
              try {
                if (channel?.readyState !== "open") return lost();
                channel.send(JSON.stringify(command));
              } catch {
                lost();
              }
            },
            events.words,
            () => events.playbackFailed?.(),
          );
          events.phase(phase);
        } else direct?.receive(event);
        return;
      }
      switch (event.type) {
        case "session.started":
          if (!opening()) return;
          clearTimeout(deadline);
          phase = "live";
          bridge = events.bridge?.(update);
          events.phase(phase);
          break;
        case "session.input_transcript.delta":
        case "session.output_transcript.delta":
          if (typeof event.delta === "string") {
            const speaker = event.type === "session.input_transcript.delta" ? "user" : "assistant";
            events.words(speaker, event.delta);
            if (Number.isFinite(event.start_ms) && Number.isFinite(event.end_ms))
              bridge?.fragment(speaker, event.delta, event.start_ms, event.end_ms);
          }
          break;
        case "session.delegation.created":
          if (
            phase === "live" &&
            event.delegation?.target === "client" &&
            typeof event.delegation.id === "string" &&
            event.delegation.id &&
            Number.isFinite(event.offset_ms)
          )
            bridge?.delegate(event.delegation.id, event.offset_ms);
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
    events.microphone?.((muted) => {
      for (const track of stream?.getAudioTracks() ?? []) track.enabled = !muted;
    });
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
