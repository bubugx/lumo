import Foundation

/// A continuous microphone clock, independent of Speech's per-task timestamps.
struct SpeechAudioPhrase {
    let number: Int
    let start: Double
    var end: Double
}

struct SpeechAudioSnapshot {
    let position: Double
    let speechEnd: Double?
    let phrase: Int
    var phrases: [SpeechAudioPhrase] = []
    var signalEnd: Double? = nil
}

struct SpeechAudioTimeline {
    private(set) var position = 0.0
    private var speechEnd: Double?
    private var signalEnd: Double?
    private var phrase = 0
    private var phrases: [SpeechAudioPhrase] = []

    var snapshot: SpeechAudioSnapshot {
        SpeechAudioSnapshot(position: position, speechEnd: speechEnd, phrase: phrase, phrases: phrases, signalEnd: signalEnd)
    }

    mutating func append(frames: Int, sampleRate: Double, level: Double) {
        guard frames > 0 && sampleRate > 0 else { return }
        let start = position
        position += Double(frames) / sampleRate
        // Keep sampled signal separate from the level used to segment louder
        // speech. A low-gain microphone can still produce valid Speech text.
        if level.isFinite && level > 0 { signalEnd = position }
        guard level >= 0.04 else { return }
        if speechEnd == nil || start - speechEnd! >= 0.65 {
            phrase += 1
            phrases.append(SpeechAudioPhrase(number: phrase, start: start, end: position))
        } else if !phrases.isEmpty {
            phrases[phrases.count - 1].end = position
        }
        speechEnd = position
    }
}

struct SpeechFinalizationPolicy {
    static func wait(hasText: Bool, hasCurrentHypothesis: Bool, hasNewSpeech: Bool, stableFor: Double) -> Double {
        if !hasText { return 6 }
        // Speech finalized the preceding task and the replacement only heard
        // silence. Its empty endAudio callback adds no information.
        if !hasCurrentHypothesis && !hasNewSpeech { return 0 }
        if hasNewSpeech || stableFor < 0.35 { return 1.4 }
        return 0.9
    }
}

/// Skydive's sentence boundary uses the room's noise floor as well as the
/// microphone level. A steady fan should not keep the command open.
struct SkydiveSpeechEndpoint {
    private var noiseFloor = 0.0
    private(set) var quiet: Double?

    mutating func resetUtterance() {
        quiet = nil
    }

    mutating func append(seconds: Double, level: Double) {
        guard seconds > 0 && level.isFinite else { return }
        let threshold = max(0.04, noiseFloor * 1.65)
        if level >= threshold {
            quiet = 0
        } else if let elapsed = quiet {
            quiet = elapsed + seconds
        }
        // Follow downward changes immediately and let a sustained level
        // raise the floor slowly enough to distinguish speech from ambience.
        let weight = min(1, seconds / 1.2)
        noiseFloor = min(level, noiseFloor + (level - noiseFloor) * weight)
    }

    func shouldFinalize(stableFor: Double) -> Bool {
        stableFor >= 0.24 && (quiet.map { $0 >= 0.62 } ?? (stableFor >= 0.85))
    }
}

struct SpeechTranscript {
    private var committed = ""
    private var sealed = ""
    private var sealedSpan: (start: Double, end: Double)?
    private var prefix = ""
    private var current = ""
    private var generation = 0
    private var audioStart = 0.0
    private var timedSpan: (start: Double, end: Double)?
    private var prefixStart: Double?
    private var currentPhrase = 0
    private var recognizedSpeechEnd: Double?
    private var recognizedAudioEnd: Double?
    private var detectedSpeech = false
    private var closed = false
    private(set) var utterance = ""

    var text: String { Self.joined(committed, Self.joined(sealed, Self.joined(prefix, current))) }
    var pending: Bool { !current.isEmpty }

    /// A recognition task owns exactly one replaceable hypothesis. Finalizing
    /// it seals that text once; late callbacks cannot append it a second time.
    mutating func beginGeneration(_ generation: Int, audio: SpeechAudioSnapshot) {
        guard !closed && generation > self.generation else { return }
        committed = text
        sealed = ""
        sealedSpan = nil
        prefix = ""
        current = ""
        timedSpan = nil
        prefixStart = nil
        currentPhrase = audio.phrase
        self.generation = generation
        audioStart = audio.position
        detectedSpeech = false
    }

    /// Apple Speech detects a new task's speech independently of microphone
    /// gain. Neither background noise nor our visual meter authorizes replay.
    mutating func markSpeechDetected(generation: Int) {
        guard !closed && generation == self.generation else { return }
        detectedSpeech = true
    }

    /// Apple's utterance-final callback is a boundary even when a quiet
    /// microphone never reaches the visual meter's segmentation threshold.
    mutating func sealUtterance(generation: Int) {
        guard !closed && generation == self.generation && pending else { return }
        sealed = Self.joined(sealed, Self.joined(prefix, current))
        if let span = timedSpan {
            sealedSpan = (sealedSpan?.start ?? prefixStart ?? span.start, span.end)
        }
        prefix = ""
        current = ""
        prefixStart = nil
        timedSpan = nil
    }

    func hasNewSpeech(_ audio: SpeechAudioSnapshot) -> Bool {
        guard let signalEnd = audio.signalEnd ?? audio.speechEnd else { return false }
        return signalEnd > max(audioStart, recognizedAudioEnd ?? 0) + 0.015
    }

    @discardableResult
    mutating func update(_ text: String, utterance: String, span: (start: Double, end: Double)?, generation: Int, audio: SpeechAudioSnapshot) -> Bool {
        guard !closed && generation == self.generation else { return false }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        // A newly rearmed task may replay results over ambient microphone noise.
        // Only Speech's own per-task detection can authorize its first phrase;
        // a nonzero RMS value cannot distinguish noise from quiet speech.
        if !committed.isEmpty && current.isEmpty && !detectedSpeech { return false }

        let nextSpan = span.flatMap { value -> (start: Double, end: Double)? in
            guard value.end > value.start, value.start >= 0,
                  audioStart + value.end <= audio.position + 0.1 else { return nil }
            return (audioStart + value.start, audioStart + value.end)
        }
        if let sealedSpan = sealedSpan, let next = nextSpan {
            // Same utterance delivered through hypothesis and final callbacks.
            if next.end <= sealedSpan.end + 0.05 { return false }
            if next.start <= sealedSpan.start + 0.05 {
                // Some multi-utterance tasks return a cumulative transcription.
                // It replaces this task's sealed prefix using its audio span.
                sealed = ""
                self.sealedSpan = nil
            }
        }
        let visible = Self.joined(prefix, current)
        let previous = Self.words(current)
        let normalized = Self.words(text)
        // A recognizer callback may lag behind the microphone. Use the voice
        // interval covered by its timestamps, not a newer phrase already in
        // the capture buffer, when assigning the hypothesis to an owner.
        let capturedPhrase = nextSpan.flatMap { span in
            audio.phrases.last { $0.start < span.end + 0.05 && $0.end > span.start - 0.05 }
        }
        let evidencedEnd = capturedPhrase?.end ?? (
            !audio.phrases.isEmpty && nextSpan != nil
                ? recognizedSpeechEnd
                : audio.speechEnd
        )
        let evidencedPhrase = capturedPhrase?.number ?? (
            !audio.phrases.isEmpty && nextSpan != nil ? currentPhrase : audio.phrase
        )
        let newSpeech = (evidencedEnd ?? 0) > max(audioStart, recognizedSpeechEnd ?? 0) + 0.015
        let newPhrase = evidencedPhrase > currentPhrase && newSpeech
        let follows: Bool
        if let next = nextSpan, let prior = timedSpan {
            follows = next.start >= prior.end - 0.05 && next.start > prior.start + 0.15
        } else {
            follows = false
        }
        // A cumulative result covers earlier audio, even if punctuation or its
        // words were revised. Its timestamps, rather than repeated text, own it.
        let restoresPrefix: Bool
        if let start = prefixStart, let next = nextSpan, let prior = timedSpan {
            restoresPrefix = next.start <= start + 0.05 && next.end >= prior.end - 0.05
        } else {
            restoresPrefix = !prefix.isEmpty && normalized.hasPrefix(Self.words(prefix) + previous)
        }
        let revisesCurrent = normalized.hasPrefix(previous) || previous.hasPrefix(normalized)
        let startsNewSpan = pending && newPhrase &&
            (follows || ((nextSpan == nil || timedSpan == nil) && !revisesCurrent))

        if restoresPrefix {
            prefix = ""
            prefixStart = nil
        } else if startsNewSpan {
            prefix = visible
            prefixStart = prefixStart ?? timedSpan?.start
        }
        current = text
        self.utterance = utterance
        // A final timestamp correction must not move the audio ownership into
        // the silence after it; that would also swallow the next real phrase.
        if startsNewSpan { timedSpan = nextSpan }
        else if !(follows && !newSpeech) { timedSpan = nextSpan ?? timedSpan }
        if nextSpan != nil || normalized != previous || startsNewSpan {
            currentPhrase = evidencedPhrase
            recognizedSpeechEnd = evidencedEnd ?? recognizedSpeechEnd
        }
        if let signalEnd = audio.signalEnd ?? audio.speechEnd {
            recognizedAudioEnd = max(recognizedAudioEnd ?? 0, min(signalEnd, nextSpan?.end ?? audio.position))
        }
        return true
    }

    mutating func close() { closed = true }

    private static func joined(_ left: String, _ right: String) -> String {
        if left.isEmpty { return right }
        if right.isEmpty { return left }
        return left + " " + right
    }

    private static func words(_ text: String) -> String {
        String(text.lowercased().unicodeScalars.filter(CharacterSet.alphanumerics.contains))
    }
}
