import Foundation

struct SpeechTranscript {
    private var committed = ""
    private var prefix = ""
    private var current = ""
    private var timedSpan: (start: Double, end: Double)?
    private var resumed = false
    private(set) var utterance = ""

    var text: String { Self.joined(committed, Self.joined(prefix, current)) }
    var pending: Bool { !current.isEmpty }

    mutating func speechResumed() {
        if pending { resumed = true }
    }

    mutating func update(_ text: String, utterance: String, span: (start: Double, end: Double)?) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }

        let visible = Self.joined(prefix, current)
        let normalized = Self.words(text)
        let previous = Self.words(current)
        let follows: Bool
        if let next = span, let prior = timedSpan {
            follows = next.start >= prior.end - 0.05 && next.start > prior.start + 0.15
        } else {
            follows = false
        }
        let normalizedPrefix = Self.words(prefix)
        let normalizedVisible = normalizedPrefix + previous
        let restoresPrefix = !normalizedPrefix.isEmpty && normalized.hasPrefix(normalizedVisible)
        let revisesCurrent = normalized.hasPrefix(previous) || previous.hasPrefix(normalized)
        let startsNewSpan = pending &&
            (follows || (resumed && !revisesCurrent && (span == nil || timedSpan == nil)))

        if restoresPrefix {
            prefix = ""
        } else if startsNewSpan {
            // Some dictation engines roll the result forward after a pause.
            // Keep its previous text and let revisions replace only the new span.
            prefix = visible
        }
        current = text
        self.utterance = utterance
        timedSpan = startsNewSpan ? span : span ?? timedSpan
        // Speech may repeat the previous hypothesis once after audio resumes.
        if startsNewSpan || normalized != previous { resumed = false }
    }

    mutating func commit() {
        committed = text
        prefix = ""
        current = ""
        timedSpan = nil
        resumed = false
    }

    private static func joined(_ left: String, _ right: String) -> String {
        if left.isEmpty { return right }
        if right.isEmpty { return left }
        return left + " " + right
    }

    private static func words(_ text: String) -> String {
        String(text.lowercased().unicodeScalars.filter(CharacterSet.alphanumerics.contains))
    }
}
