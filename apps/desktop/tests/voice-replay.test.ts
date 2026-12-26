import { afterEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { VoiceController, type VoiceEvent } from "../src/lib/voice-controller";

const bridge = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  uid: () => crypto.randomUUID(),
  errorText: String,
  call: bridge.call,
}));
vi.mock("../src/lib/usage", () => ({ recordAgentOutcome: vi.fn(), recordFeatureUsage: vi.fn() }));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));
import { sendLumoMessage } from "../src/lib/lumo";
import { handleEvent, useHub } from "../src/lib/store";

const initial = useHub.getState();
type ReplayCase = {
  name: string;
  expected: string;
  events: Omit<VoiceEvent, "id">[];
  accepted: number;
  rejected: number;
};
afterEach(() => vi.restoreAllMocks());

it.skipIf(process.platform !== "darwin")(
  "replays production Swift transcript events through the voice controller and the real Lumo store exactly once",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "lumo-voice-replay-"));
    try {
      const main = join(scratch, "main.swift");
      const executable = join(scratch, "replay");
      await writeFile(
        main,
        `
import Foundation
let sentence = "帮我打开浏览器"
func audio(_ position: Double, _ speechEnd: Double?, _ phrase: Int) -> SpeechAudioSnapshot {
    SpeechAudioSnapshot(position: position, speechEnd: speechEnd, phrase: phrase)
}
var cases: [[String: Any]] = []
var transcript = SpeechTranscript()
var events: [[String: Any]] = []
var accepted = 0
var rejected = 0
func frame(_ text: String, span: (Double, Double), generation: Int, audio: SpeechAudioSnapshot) {
    if transcript.update(text, utterance: text, span: (span.0, span.1), generation: generation, audio: audio) {
        accepted += 1
        events.append(["kind": "partial", "text": transcript.text])
    } else { rejected += 1 }
}
func finish(_ name: String, expected: String) {
    transcript.close()
    precondition(transcript.text == expected, "unexpected production Swift transcript: \\(transcript.text)")
    events.append(["kind": "final", "text": transcript.text, "utterance": transcript.utterance, "confirmed": false])
    cases.append(["name": name, "expected": expected, "events": events, "accepted": accepted, "rejected": rejected])
}
transcript.beginGeneration(1, audio: audio(0, nil, 0))
transcript.markSpeechDetected(generation: 1)
frame(sentence, span: (0.0, 0.8), generation: 1, audio: audio(0.9, 0.8, 1))
// Same audio, drifting timestamps, repeated callback, and punctuation revision.
frame(sentence, span: (0.9, 1.8), generation: 1, audio: audio(2.1, 0.8, 1))
frame(sentence, span: (1.9, 2.8), generation: 1, audio: audio(3.0, 0.8, 1))
transcript.beginGeneration(2, audio: audio(3.0, 0.8, 1))
// No new captured speech: even a growing replay cannot append another sentence.
for (index, text) in [sentence, sentence, sentence + "并搜索", sentence + "并搜索文档"].enumerated() {
    frame(text, span: (0, 0.5), generation: 2, audio: audio(3.6 + Double(index) * 0.1, 0.8, 1))
}
finish("timestamp-drift-and-silent-cumulative-replay", expected: sentence)

transcript = SpeechTranscript(); events = []; accepted = 0; rejected = 0
var microphone = SpeechAudioTimeline()
transcript.beginGeneration(1, audio: microphone.snapshot)
transcript.markSpeechDetected(generation: 1)
microphone.append(frames: 48000, sampleRate: 48000, level: 0.2)
frame(sentence, span: (0, 1), generation: 1, audio: microphone.snapshot)
transcript.beginGeneration(2, audio: microphone.snapshot)
// A real microphone has a non-zero noise floor even while nobody speaks.
// Apple didDetectSpeech is deliberately absent for these synthetic callbacks.
for text in [sentence, sentence, sentence + "并搜索", sentence + "并搜索文档"] {
    microphone.append(frames: 24000, sampleRate: 48000, level: 0.0002)
    frame(text, span: (0, 0.4), generation: 2, audio: microphone.snapshot)
}
finish("background-noise-does-not-own-another-copy", expected: sentence)

transcript = SpeechTranscript(); events = []; accepted = 0; rejected = 0
transcript.beginGeneration(1, audio: audio(0, nil, 0))
transcript.markSpeechDetected(generation: 1)
frame(sentence, span: (0.1, 0.8), generation: 1, audio: audio(0.9, 0.8, 1))
frame("访问文", span: (1.5, 1.8), generation: 1, audio: audio(1.9, 1.8, 2))
frame(sentence + "，访问文档", span: (0.1, 2.2), generation: 1, audio: audio(2.3, 2.2, 2))
finish("live-cumulative-revision-retains-new-words", expected: sentence + "，访问文档")

transcript = SpeechTranscript(); events = []; accepted = 0; rejected = 0
transcript.beginGeneration(1, audio: audio(0, nil, 0))
transcript.markSpeechDetected(generation: 1)
frame(sentence, span: (0.1, 0.8), generation: 1, audio: audio(0.9, 0.8, 1))
transcript.beginGeneration(2, audio: audio(0.9, 0.8, 1))
transcript.markSpeechDetected(generation: 2)
// Saying the same words again owns separate captured audio and stays intact.
frame(sentence, span: (0.8, 1.5), generation: 2, audio: audio(2.5, 2.4, 2))
finish("intentional-repetition-in-new-audio-remains", expected: sentence + " " + sentence)

transcript = SpeechTranscript(); events = []; accepted = 0; rejected = 0
microphone = SpeechAudioTimeline()
transcript.beginGeneration(1, audio: microphone.snapshot)
transcript.markSpeechDetected(generation: 1)
microphone.append(frames: 48000, sampleRate: 48000, level: 0.002)
frame(sentence, span: (0, 1), generation: 1, audio: microphone.snapshot)
transcript.beginGeneration(2, audio: microphone.snapshot)
microphone.append(frames: 48000, sampleRate: 48000, level: 0.002)
transcript.markSpeechDetected(generation: 2)
frame("访问文档", span: (0, 1), generation: 2, audio: microphone.snapshot)
finish("system-detected-low-gain-speech-remains", expected: sentence + " 访问文档")

transcript = SpeechTranscript(); events = []; accepted = 0; rejected = 0
microphone = SpeechAudioTimeline()
transcript.beginGeneration(1, audio: microphone.snapshot)
transcript.markSpeechDetected(generation: 1)
microphone.append(frames: 38400, sampleRate: 48000, level: 0.002)
frame(sentence, span: (0, 0.8), generation: 1, audio: microphone.snapshot)
transcript.sealUtterance(generation: 1)
microphone.append(frames: 38400, sampleRate: 48000, level: 0.0002)
microphone.append(frames: 38400, sampleRate: 48000, level: 0.002)
frame("访问文档", span: (1.6, 2.4), generation: 1, audio: microphone.snapshot)
frame(sentence + "，访问文档", span: (0, 2.4), generation: 1, audio: microphone.snapshot)
finish("quiet-multi-utterance-final-and-cumulative-revision", expected: sentence + "，访问文档")
let output = try JSONSerialization.data(withJSONObject: cases, options: [.prettyPrinted, .sortedKeys])
FileHandle.standardOutput.write(output)
`,
      );
      const built = spawnSync(
        "xcrun",
        ["swiftc", resolve("src-tauri/src/voice/transcript.swift"), main, "-o", executable],
        { encoding: "utf8", timeout: 45_000 },
      );
      expect(built.status, built.stderr || String(built.error)).toBe(0);
      const ran = spawnSync(executable, [], { encoding: "utf8", timeout: 5_000 });
      expect(ran.status, ran.stderr || String(ran.error)).toBe(0);
      const cases: ReplayCase[] = JSON.parse(ran.stdout);
      const results = [];
      for (const replay of cases) {
        useHub.setState({
          ...initial,
          ready: true,
          sessions: [],
          workspaces: [],
          activeSession: "",
          activeWorkspace: "",
          resources: [],
          detections: [{ id: "codex", installed: true }],
        });
        bridge.call.mockReset().mockImplementation(async (command, args) => {
          if (command === "session_directory") return "/fixture/lumo-replay";
          if (command === "run_agent") {
            queueMicrotask(() =>
              handleEvent({
                sessionId: args.request.sessionId,
                runId: args.request.runId,
                kind: "done",
                data: { status: "completed" },
              }),
            );
          }
        });
        const sends: string[] = [];
        let draft = "";
        const voice = new VoiceController({
          start: async () => {},
          stop: async () => {},
          read: () => draft,
          write: (_target, text) => {
            draft = text;
          },
          changed: () => {},
          send: async (_target, text) => {
            sends.push(text);
            await sendLumoMessage(text, voice.state.id);
          },
        });
        await voice.start({ workspaceId: "", name: "Lumo 管家" });
        const id = voice.state.id;
        voice.receive({ id, kind: "ready" });
        for (const event of replay.events.slice(0, -1)) voice.receive({ id, ...event });
        expect(sends).toEqual([]);
        await voice.requestSend();
        // An explicit send requests finalization. A usable, finalized transcript can be sent.
        voice.receive({ id, ...replay.events.at(-1)!, confirmed: true });
        // A duplicated terminal transport event must not submit again.
        voice.receive({ id, ...replay.events.at(-1)! });
        await vi.waitFor(() => expect(useHub.getState().sessions[0]?.status).toBe("completed"));
        await vi.waitFor(() => expect(voice.state.phase).toBe("idle"));
        const lumo = useHub.getState().sessions.find((session) => session.kind === "lumo")!;
        const users = lumo.messages.filter((message) => message.role === "user");
        const text = users[0].blocks
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("\n");
        expect(sends).toEqual([replay.expected]);
        expect(users).toHaveLength(1);
        expect(text).toBe(replay.expected);
        expect(text.match(/帮我打开浏览器/g)).toHaveLength(
          replay.expected.match(/帮我打开浏览器/g)!.length,
        );
        expect(bridge.call.mock.calls.filter(([command]) => command === "run_agent")).toHaveLength(
          1,
        );
        results.push({
          name: replay.name,
          sends: sends.length,
          userMessages: users.length,
          executions: 1,
          text,
        });
        await voice.cancel();
      }
      const output = process.env.LUMO_VOICE_REPLAY_QA_OUTPUT;
      if (output) {
        await mkdir(output, { recursive: true });
        await writeFile(
          join(output, "speech-replay-events.json"),
          JSON.stringify(
            {
              syntheticCallbacks: true,
              syntheticSpeechDetectionAndAudio: true,
              productionSwift: "apps/desktop/src-tauri/src/voice/transcript.swift",
              eventsInclude: "accepted partial and terminal only",
              cases,
            },
            null,
            2,
          ),
        );
        await writeFile(
          join(output, "speech-replay-integration.json"),
          JSON.stringify(
            {
              passed: true,
              path: [
                "production SpeechTranscript.swift",
                "production VoiceController",
                "real sendLumoMessage",
                "real store.send and hub runtime",
                "isolated run_agent IPC",
              ],
              syntheticRecognitionAndAudio: true,
              actualAgentExecuted: false,
              results,
            },
            null,
            2,
          ),
        );
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
  60_000,
);
