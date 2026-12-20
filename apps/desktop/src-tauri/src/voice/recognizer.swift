import Foundation
import Speech
import AVFoundation

let language = CommandLine.arguments.dropFirst().first ?? "zh-CN"
let outputLock = NSLock()
func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    outputLock.lock()
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
    outputLock.unlock()
}

let engine = AVAudioEngine()
let requestLock = NSLock()
var request: SFSpeechAudioBufferRecognitionRequest?
var task: SFSpeechRecognitionTask?
var generation = 0
var finishing = false
var completed = false
var transcript = SpeechTranscript()
var finalConfirmed = false
var tapped = false
var commandCandidate = ""
var commandWork: DispatchWorkItem?
var lastVoice: TimeInterval?

func releaseAudio() {
    engine.stop()
    if tapped {
        engine.inputNode.removeTap(onBus: 0)
        tapped = false
    }
}

func finish(_ error: String? = nil) {
    guard !completed else { return }
    completed = true
    releaseAudio()
    if let error = error {
        emit(["kind": "error", "text": error])
    } else {
        emit(["kind": "final", "text": transcript.text, "utterance": transcript.utterance, "confirmed": finalConfirmed])
    }
    task?.cancel()
    exit(error == nil ? 0 : 1)
}

func stopRecognition(timeout: TimeInterval = 6) {
    guard !finishing && !completed else { return }
    finishing = true
    releaseAudio()
    if let request = request {
        request.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { finish() }
    } else {
        finish()
    }
}

func recognize(_ recognizer: SFSpeechRecognizer) {
    let audioRequest = SFSpeechAudioBufferRecognitionRequest()
    audioRequest.shouldReportPartialResults = true
    audioRequest.taskHint = .dictation
    if recognizer.supportsOnDeviceRecognition { audioRequest.requiresOnDeviceRecognition = true }
    generation += 1
    let currentGeneration = generation
    task = recognizer.recognitionTask(with: audioRequest) { result, error in
        DispatchQueue.main.async {
            guard !completed && generation == currentGeneration else { return }
            if let result = result {
                let best = result.bestTranscription
                let raw = best.formattedString
                let segments = best.segments
                var lastStart = 0
                for index in segments.indices.dropFirst() {
                    let gap = segments[index].timestamp - segments[index - 1].timestamp - segments[index - 1].duration
                    if gap >= 0.8 { lastStart = segments[index].substringRange.location }
                }
                let utterance = (raw as NSString).substring(from: min(lastStart, (raw as NSString).length))
                let span = segments.first.flatMap { first in
                    segments.last.flatMap { last in
                        let end = last.timestamp + last.duration
                        return end > first.timestamp ? (start: first.timestamp, end: end) : nil
                    }
                }
                if !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    transcript.update(raw, utterance: utterance, span: span)
                    finalConfirmed = result.isFinal
                    emit(["kind": "partial", "text": transcript.text])
                }
                let normalized = utterance.replacingOccurrences(of: "[\\s，。！？、,.!?：:;；]", with: "", options: .regularExpression).lowercased()
                let isCommand = ["确认发送", "lumo发送", "lumosend"].contains(normalized)
                if isCommand && !finishing {
                    if result.isFinal {
                        emit(["kind": "utterance", "text": transcript.text, "utterance": utterance])
                    } else if commandCandidate != transcript.text {
                        commandWork?.cancel()
                        let expected = transcript.text
                        commandCandidate = expected
                        let work = DispatchWorkItem {
                            if !completed && !finishing && transcript.text == expected {
                                emit(["kind": "utterance", "text": expected, "utterance": utterance])
                            }
                        }
                        commandWork = work
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.7, execute: work)
                    }
                } else {
                    commandCandidate = ""
                    commandWork?.cancel()
                }
                if result.isFinal {
                    if finishing {
                        finish()
                    } else {
                        // Keep the microphone and the original recording alive after
                        // Speech closes an utterance on its own.
                        transcript.commit()
                        commandWork?.cancel()
                        commandCandidate = ""
                        recognize(recognizer)
                    }
                    return
                }
            }
            if let error = error {
                // A stop can yield a no-speech error after a previous task was finalized.
                if finishing { finish() }
                else { finish("语音识别中断：\(error.localizedDescription)。请检查麦克风和系统听写设置后重试。") }
            }
        }
    }
    requestLock.lock()
    request = audioRequest
    requestLock.unlock()
}

func startRecognition() {
    guard !finishing && !completed else { return }
    guard let speechRecognizer = SFSpeechRecognizer(locale: Locale(identifier: language)), speechRecognizer.isAvailable else {
        finish("系统语音识别暂不可用。请检查网络连接，并在系统设置中启用听写。")
        return
    }
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0 && format.channelCount > 0 else {
        finish("没有可用的麦克风。请连接麦克风后重试。")
        return
    }

    recognize(speechRecognizer)
    var lastMeter = -Double.infinity
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        requestLock.lock()
        request?.append(buffer)
        requestLock.unlock()
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastMeter >= 0.09, let channel = buffer.floatChannelData?[0] {
            lastMeter = now
            var sum: Float = 0
            for index in 0..<Int(buffer.frameLength) { sum += channel[index] * channel[index] }
            let rms = sqrt(sum / Float(max(1, buffer.frameLength)))
            let level = min(1, max(0, Double(rms) * 12))
            if level >= 0.12 {
                DispatchQueue.main.async {
                    if let lastVoice = lastVoice, now - lastVoice >= 0.65 { transcript.speechResumed() }
                    lastVoice = now
                }
            }
            emit(["kind": "level", "level": level])
        }
    }
    tapped = true
    do {
        engine.prepare()
        try engine.start()
        emit(["kind": "ready"])
    } catch {
        finish("无法启动麦克风：\(error.localizedDescription)")
    }
}

@main
struct SpeechInput {
    static func main() {
        DispatchQueue.global(qos: .userInitiated).async {
            while let command = readLine() {
                DispatchQueue.main.async {
                    if command == "cancel" {
                        completed = true
                        releaseAudio()
                        task?.cancel()
                        exit(0)
                    }
                    if command == "stop" { stopRecognition() }
                }
            }
            DispatchQueue.main.async {
                completed = true
                releaseAudio()
                task?.cancel()
                exit(0)
            }
        }
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard !finishing && !completed else { return }
                guard status == .authorized else {
                    finish("请在系统设置 → 隐私与安全性 → 语音识别中允许 Lumo。")
                    return
                }
                AVCaptureDevice.requestAccess(for: .audio) { allowed in
                    DispatchQueue.main.async {
                        if allowed { startRecognition() }
                        else { finish("麦克风权限未开启。请在系统设置 → 隐私与安全性 → 麦克风中允许 Lumo。") }
                    }
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 92) { stopRecognition(timeout: 5) }
        RunLoop.main.run()
    }
}
