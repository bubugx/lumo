import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test(
  "macOS dictation retains completed phrases and replaces only the current hypothesis",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lumo-voice-transcript-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const main = join(directory, "main.swift");
    const executable = join(directory, "verify");
    const voice = resolve(import.meta.dirname, "../../apps/desktop/src-tauri/src/voice");
    // Exercise the real callback without running the permission or microphone entry point.
    const recognizer = await readFile(join(voice, "recognizer.swift"), "utf8");
    const callbacks = join(directory, "recognizer.swift");
    await writeFile(callbacks, recognizer.replace(/^@main$/m, ""));
    await writeFile(
      main,
      `
import Speech

func audio(_ position: Double, _ speechEnd: Double?, _ phrase: Int) -> SpeechAudioSnapshot {
    SpeechAudioSnapshot(position: position, speechEnd: speechEnd, phrase: phrase)
}
let emptyAudio = audio(0, nil, 0)

// Rolling partials and cumulative revisions belong to the same audio spans.
var timed = SpeechTranscript()
timed.beginGeneration(1, audio: emptyAudio)
timed.update("第一句话", utterance: "第一句话", span: (0.1, 0.8), generation: 1, audio: audio(0.9, 0.8, 1))
timed.update("下一句", utterance: "下一句", span: (1.5, 1.8), generation: 1, audio: audio(1.9, 1.8, 2))
precondition(timed.text == "第一句话 下一句")
timed.update("下一句话", utterance: "下一句话", span: (1.5, 2.2), generation: 1, audio: audio(2.3, 2.2, 2))
precondition(timed.text == "第一句话 下一句话")
timed.update("第一句话，下一句话。", utterance: "下一句话。", span: (0.1, 2.2), generation: 1, audio: audio(2.4, 2.2, 2))
precondition(timed.text == "第一句话，下一句话。")
timed.beginGeneration(2, audio: audio(2.4, 2.2, 2))
timed.markSpeechDetected(generation: 2)
timed.update("第三句话", utterance: "第三句话", span: (0.6, 1.1), generation: 2, audio: audio(3.6, 3.5, 3))
precondition(timed.text == "第一句话，下一句话。 第三句话")

// Final callbacks can move Speech timestamps without capturing new speech.
// This previously entered startsNewSpan and duplicated the whole sentence.
var retimed = SpeechTranscript()
retimed.beginGeneration(1, audio: emptyAudio)
retimed.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (0.0, 0.8), generation: 1, audio: audio(0.9, 0.8, 1))
retimed.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (0.9, 1.8), generation: 1, audio: audio(2.1, 0.8, 1))
precondition(retimed.text == "帮我打开浏览器", "retiming without new speech must replace")
retimed.update("帮我打开浏览器。", utterance: "帮我打开浏览器。", span: (1.9, 2.8), generation: 1, audio: audio(3.0, 0.8, 1))
precondition(retimed.text == "帮我打开浏览器。", "multiple final revisions still own one phrase")
retimed.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (3.5, 4.3), generation: 1, audio: audio(4.4, 4.3, 2))
precondition(retimed.text == "帮我打开浏览器。 帮我打开浏览器", "retiming must not steal ownership of future audio")

// A rearmed task that has only heard silence does not own the old phrase,
// regardless of how many times it replays it or expands the hypothesis.
var replayed = SpeechTranscript()
replayed.beginGeneration(1, audio: emptyAudio)
replayed.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (0.0, 1.0), generation: 1, audio: audio(1.2, 1.0, 1))
replayed.beginGeneration(2, audio: audio(1.2, 1.0, 1))
for (index, text) in ["帮我打开浏览器", "帮我打开浏览器", "帮我打开浏览器并搜索", "帮我打开浏览器并搜索文档"].enumerated() {
    let accepted = replayed.update(text, utterance: text, span: (0.0, 0.5), generation: 2, audio: audio(1.8 + Double(index) * 0.1, 1.0, 1))
    precondition(!accepted)
    precondition(replayed.text == "帮我打开浏览器", "silent replay must not duplicate committed audio")
}
replayed.markSpeechDetected(generation: 2)
replayed.update("访问文档", utterance: "访问文档", span: (1.0, 1.5), generation: 2, audio: audio(2.8, 2.7, 2))
replayed.update("访问项目文档", utterance: "访问项目文档", span: (1.0, 1.8), generation: 2, audio: audio(3.1, 3.0, 2))
precondition(replayed.text == "帮我打开浏览器 访问项目文档")

// Actual repetition has separate captured audio and must be preserved.
var repeated = SpeechTranscript()
repeated.beginGeneration(1, audio: emptyAudio)
repeated.update("打开浏览器", utterance: "打开浏览器", span: (0.1, 0.8), generation: 1, audio: audio(0.9, 0.8, 1))
repeated.update("打开浏览器", utterance: "打开浏览器", span: (1.6, 2.3), generation: 1, audio: audio(2.4, 2.3, 2))
precondition(repeated.text == "打开浏览器 打开浏览器", "real repetition in a second audio phrase must remain")
repeated.beginGeneration(2, audio: audio(2.4, 2.3, 2))
repeated.markSpeechDetected(generation: 2)
repeated.update("打开浏览器", utterance: "打开浏览器", span: (0.6, 1.3), generation: 2, audio: audio(3.8, 3.7, 3))
precondition(repeated.text == "打开浏览器 打开浏览器 打开浏览器", "repetition in another generation is real new audio")
let prior = repeated.text
precondition(!repeated.update("迟到的旧结果", utterance: "旧结果", span: (0.0, 1.0), generation: 1, audio: audio(4.0, 3.7, 3)))
precondition(repeated.text == prior)
repeated.close()
precondition(!repeated.update("关闭后的结果", utterance: "关闭后的结果", span: nil, generation: 2, audio: audio(4.0, 3.7, 3)))
precondition(repeated.text == prior)

// Preserve engines that omit usable timing, while revisions still replace.
var untimed = SpeechTranscript()
untimed.beginGeneration(1, audio: emptyAudio)
untimed.update("打开浏", utterance: "打开浏", span: nil, generation: 1, audio: audio(0.7, 0.6, 1))
untimed.update("打开浏览器", utterance: "打开浏览器", span: nil, generation: 1, audio: audio(1.0, 0.9, 1))
untimed.update("打开浏览器。", utterance: "打开浏览器。", span: nil, generation: 1, audio: audio(2.0, 1.9, 2))
untimed.update("访问文档", utterance: "访问文档", span: nil, generation: 1, audio: audio(2.2, 2.1, 2))
precondition(untimed.text == "打开浏览器。 访问文档")
untimed.update("访问项目文档", utterance: "访问项目文档", span: nil, generation: 1, audio: audio(2.4, 2.3, 2))
precondition(untimed.text == "打开浏览器。 访问项目文档")

// The first hypothesis after a pause may omit timestamps that arrive on revision.
for firstTimed in [true, false] {
    var mixed = SpeechTranscript()
    mixed.beginGeneration(1, audio: emptyAudio)
    mixed.update("第一句", utterance: "第一句", span: firstTimed ? (0, 0.8) : nil, generation: 1, audio: audio(0.9, 0.8, 1))
    mixed.update("第二", utterance: "第二", span: firstTimed ? nil : (1.6, 1.9), generation: 1, audio: audio(2.0, 1.9, 2))
    mixed.update("第二句", utterance: "第二句", span: (1.6, 2.4), generation: 1, audio: audio(2.5, 2.4, 2))
    precondition(mixed.text == "第一句 第二句", "mixed timestamps must preserve both phrases")
}

// The capture clock advances through silence but only actual voice starts a phrase.
var clock = SpeechAudioTimeline()
clock.append(frames: 4800, sampleRate: 48000, level: 0.2)
precondition(clock.snapshot.phrase == 1)
clock.append(frames: 48000, sampleRate: 48000, level: 0)
precondition(clock.snapshot.phrase == 1)
clock.append(frames: 4800, sampleRate: 48000, level: 0.2)
precondition(clock.snapshot.phrase == 2)
precondition(abs(clock.snapshot.position - 1.2) < 0.001)

// Audio can reach the main queue before the matching Speech callback. An old
// callback must not claim the new phrase just because it was captured already.
var delayedClock = SpeechAudioTimeline()
delayedClock.append(frames: 38400, sampleRate: 48000, level: 0.2)
delayedClock.append(frames: 38400, sampleRate: 48000, level: 0)
delayedClock.append(frames: 38400, sampleRate: 48000, level: 0.2)
var delayed = SpeechTranscript()
delayed.beginGeneration(1, audio: emptyAudio)
delayed.update("第一句", utterance: "第一句", span: (0, 0.8), generation: 1, audio: delayedClock.snapshot)
delayed.update("下一句", utterance: "下一句", span: (1.6, 2.4), generation: 1, audio: delayedClock.snapshot)
precondition(delayed.text == "第一句 下一句", "callbacks own their timestamped audio, not all audio already captured")

// Apple Speech may recognize a low-gain microphone below the visual speech
// threshold. New sampled signal must still be eligible for a new generation.
var quietClock = SpeechAudioTimeline()
var quiet = SpeechTranscript()
quiet.beginGeneration(1, audio: quietClock.snapshot)
quietClock.append(frames: 38400, sampleRate: 48000, level: 0.2)
quiet.update("第一句", utterance: "第一句", span: (0, 0.8), generation: 1, audio: quietClock.snapshot)
quiet.beginGeneration(2, audio: quietClock.snapshot)
quiet.markSpeechDetected(generation: 2)
quietClock.append(frames: 38400, sampleRate: 48000, level: 0)
quietClock.append(frames: 38400, sampleRate: 48000, level: 0.002)
precondition(quiet.update("低音量的新句", utterance: "低音量的新句", span: (0.8, 1.6), generation: 2, audio: quietClock.snapshot), "recognized quiet audio must not be rejected by the 0.04 meter threshold")
precondition(quiet.text == "第一句 低音量的新句")
quiet.beginGeneration(3, audio: quietClock.snapshot)
quiet.markSpeechDetected(generation: 3)
quietClock.append(frames: 38400, sampleRate: 48000, level: 0)
quietClock.append(frames: 38400, sampleRate: 48000, level: 0.002)
quiet.update("低音量的新句", utterance: "低音量的新句", span: (0.8, 1.6), generation: 3, audio: quietClock.snapshot)
precondition(quiet.text == "第一句 低音量的新句 低音量的新句", "actual quiet repetition owns a different sampled interval")

// Microphone silence has a nonzero noise floor. Sample energy alone is not
// evidence that the next recognition task detected another spoken sentence.
var noiseClock = SpeechAudioTimeline()
var noise = SpeechTranscript()
noise.beginGeneration(1, audio: noiseClock.snapshot)
noiseClock.append(frames: 38400, sampleRate: 48000, level: 0.2)
noise.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (0, 0.8), generation: 1, audio: noiseClock.snapshot)
noise.beginGeneration(2, audio: noiseClock.snapshot)
noiseClock.append(frames: 48000, sampleRate: 48000, level: 0.0002)
precondition(!noise.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (0, 0.8), generation: 2, audio: noiseClock.snapshot), "ambient noise must not authorize another copy of the old phrase")
precondition(noise.text == "帮我打开浏览器")

// didFinishRecognition seals an utterance, not the whole recognition task.
// This boundary must retain quiet subsequent phrases within the same task.
var quietUtterances = SpeechTranscript()
var quietUtteranceClock = SpeechAudioTimeline()
quietUtterances.beginGeneration(1, audio: quietUtteranceClock.snapshot)
quietUtterances.markSpeechDetected(generation: 1)
quietUtteranceClock.append(frames: 38400, sampleRate: 48000, level: 0.002)
quietUtterances.update("低音量第一句", utterance: "低音量第一句", span: (0, 0.8), generation: 1, audio: quietUtteranceClock.snapshot)
quietUtterances.sealUtterance(generation: 1)
// A duplicate hypothesis/final for sealed audio is idempotent.
precondition(!quietUtterances.update("低音量第一句", utterance: "低音量第一句", span: (0, 0.8), generation: 1, audio: quietUtteranceClock.snapshot))
quietUtteranceClock.append(frames: 38400, sampleRate: 48000, level: 0.0002)
quietUtteranceClock.append(frames: 38400, sampleRate: 48000, level: 0.002)
quietUtterances.update("低音量第二句", utterance: "低音量第二句", span: (1.6, 2.4), generation: 1, audio: quietUtteranceClock.snapshot)
precondition(quietUtterances.text == "低音量第一句 低音量第二句")
quietUtterances.update("低音量第一句，低音量第二句。", utterance: "低音量第二句。", span: (0, 2.4), generation: 1, audio: quietUtteranceClock.snapshot)
precondition(quietUtterances.text == "低音量第一句，低音量第二句。", "a cumulative system transcription replaces the sealed audio it covers")
quietUtterances.sealUtterance(generation: 1)
quietUtteranceClock.append(frames: 38400, sampleRate: 48000, level: 0.0002)
quietUtteranceClock.append(frames: 38400, sampleRate: 48000, level: 0.002)
quietUtterances.update("低音量第二句", utterance: "低音量第二句", span: (3.2, 4.0), generation: 1, audio: quietUtteranceClock.snapshot)
precondition(quietUtterances.text == "低音量第一句，低音量第二句。 低音量第二句", "quiet real repetition in another finalized utterance must remain")

// Stop is prompt for a completed task followed by silence, bounded for a
// stable partial, and patient only when no transcription exists yet.
precondition(SpeechFinalizationPolicy.wait(hasText: true, hasCurrentHypothesis: false, hasNewSpeech: false, stableFor: 2) == 0)
precondition(SpeechFinalizationPolicy.wait(hasText: true, hasCurrentHypothesis: true, hasNewSpeech: false, stableFor: 1.2) == 0.9)
precondition(SpeechFinalizationPolicy.wait(hasText: true, hasCurrentHypothesis: true, hasNewSpeech: true, stableFor: 0.1) == 1.4)
precondition(SpeechFinalizationPolicy.wait(hasText: false, hasCurrentHypothesis: false, hasNewSpeech: false, stableFor: 2) == 6)

// A steady room noise level above the old absolute threshold must not block
// the endpoint. The same pause inside speech must still leave the task open.
var endpoint = SkydiveSpeechEndpoint()
for _ in 0..<55 { endpoint.append(seconds: 0.02, level: 0.07) }
endpoint.append(seconds: 0.12, level: 0.4)
for _ in 0..<23 { endpoint.append(seconds: 0.02, level: 0.07) }
precondition(!endpoint.shouldFinalize(stableFor: 0.46))
endpoint.append(seconds: 0.12, level: 0.35)
precondition(!endpoint.shouldFinalize(stableFor: 0.7))
for _ in 0..<32 { endpoint.append(seconds: 0.02, level: 0.07) }
precondition(endpoint.shouldFinalize(stableFor: 0.64))
precondition(!endpoint.shouldFinalize(stableFor: 0.12))
endpoint.resetUtterance()
precondition(!endpoint.shouldFinalize(stableFor: 0.54))
precondition(endpoint.shouldFinalize(stableFor: 0.86))

// endAudio may flush multiple finalized utterances before the task completes.
final class FixtureTranscription: SFTranscription {
    var words = ""
    override var formattedString: String { words }
    override var segments: [SFTranscriptionSegment] { [] }
}
generation = 1
transcript.beginGeneration(1, audio: emptyAudio)
finishing = true
for text in ["第一句", "第二句"] {
    let result = FixtureTranscription()
    result.words = text
    receiveTranscription(result, isFinal: true, generation: 1)
}
finish()
`,
    );
    const source = join(voice, "transcript.swift");
    const build = spawnSync("xcrun", ["swiftc", source, callbacks, main, "-o", executable], {
      encoding: "utf8",
      timeout: 45_000,
    });
    assert.equal(build.status, 0, build.stderr || String(build.error));
    const result = spawnSync(executable, { cwd: directory, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    assert.deepEqual(JSON.parse(result.stdout.trim().split("\n").at(-1)), {
      kind: "final",
      text: "第一句 第二句",
      utterance: "第二句",
      confirmed: true,
    });
  },
);
