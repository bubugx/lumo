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
var taskDelegate: SpeechTaskDelegate?
var generation = 0
var finishing = false
var completed = false
var transcript = SpeechTranscript()
var audioTimeline = SpeechAudioTimeline()
var lastTranscriptChange = ProcessInfo.processInfo.systemUptime
var finalConfirmed = false
var tapped = false
var commandCandidate = ""
var commandWork: DispatchWorkItem?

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
    transcript.close()
    commandWork?.cancel()
    releaseAudio()
    if let error = error {
        emit(["kind": "error", "text": error])
    } else {
        emit(["kind": "final", "text": transcript.text, "utterance": transcript.utterance, "confirmed": finalConfirmed])
    }
    task?.cancel()
    exit(error == nil ? 0 : 1)
}

func stopRecognition(timeout: TimeInterval? = nil) {
    guard !finishing && !completed else { return }
    finishing = true
    releaseAudio()
    requestLock.lock()
    let audio = audioTimeline.snapshot
    let currentRequest = request
    request = nil
    requestLock.unlock()
    let wait = timeout ?? SpeechFinalizationPolicy.wait(
        hasText: !transcript.text.isEmpty,
        hasCurrentHypothesis: transcript.pending,
        hasNewSpeech: transcript.hasNewSpeech(audio),
        stableFor: ProcessInfo.processInfo.systemUptime - lastTranscriptChange
    )
    if wait == 0 { finish(); return }
    if let currentRequest = currentRequest {
        currentRequest.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { finish() }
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
    requestLock.lock()
    let initialAudio = audioTimeline.snapshot
    request = audioRequest
    requestLock.unlock()
    transcript.beginGeneration(currentGeneration, audio: initialAudio)
    let delegate = SpeechTaskDelegate(generation: currentGeneration, recognizer: recognizer)
    // Speech weakly references its delegate. Keep the active owner alive until
    // the task (not just one utterance) finishes all requested recognition.
    taskDelegate = delegate
    task = recognizer.recognitionTask(with: audioRequest, delegate: delegate)
}

func receiveTranscription(_ best: SFTranscription, isFinal: Bool, generation currentGeneration: Int) {
    guard !completed && generation == currentGeneration else { return }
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
    var accepted = false
    if !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        requestLock.lock()
        let audio = audioTimeline.snapshot
        requestLock.unlock()
        let previous = transcript.text
        accepted = transcript.update(raw, utterance: utterance, span: span, generation: currentGeneration, audio: audio)
        if accepted {
            if previous != transcript.text { lastTranscriptChange = ProcessInfo.processInfo.systemUptime }
            finalConfirmed = isFinal
            emit(["kind": "partial", "text": transcript.text])
        }
    }
    let normalized = utterance.replacingOccurrences(of: "[\\s，。！？、,.!?：:;；]", with: "", options: .regularExpression).lowercased()
    let isCommand = ["确认发送", "lumo发送", "lumosend"].contains(normalized)
    if accepted && isCommand && !finishing {
        if isFinal {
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
    // endAudio can still flush more utterances before didFinishSuccessfully.
    if isFinal && accepted { transcript.sealUtterance(generation: currentGeneration) }
}

final class SpeechTaskDelegate: NSObject, SFSpeechRecognitionTaskDelegate {
    let ownerGeneration: Int
    let recognizer: SFSpeechRecognizer

    init(generation: Int, recognizer: SFSpeechRecognizer) {
        self.ownerGeneration = generation
        self.recognizer = recognizer
    }

    func speechRecognitionDidDetectSpeech(_ task: SFSpeechRecognitionTask) {
        guard !completed && ownerGeneration == generation else { return }
        transcript.markSpeechDetected(generation: ownerGeneration)
    }

    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didHypothesizeTranscription transcription: SFTranscription) {
        receiveTranscription(transcription, isFinal: false, generation: ownerGeneration)
    }

    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishRecognition recognitionResult: SFSpeechRecognitionResult) {
        receiveTranscription(recognitionResult.bestTranscription, isFinal: true, generation: ownerGeneration)
    }

    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishSuccessfully successfully: Bool) {
        guard !completed && ownerGeneration == generation else { return }
        if finishing { finish(); return }
        if !successfully {
            finish("语音识别中断：\(task.error?.localizedDescription ?? "系统未完成识别")。请检查麦克风和系统听写设置后重试。")
            return
        }
        commandWork?.cancel()
        commandCandidate = ""
        recognize(recognizer)
    }

    func speechRecognitionTaskWasCancelled(_ task: SFSpeechRecognitionTask) {
        guard !completed && ownerGeneration == generation else { return }
        if finishing { finish() }
        else { finish("系统语音识别已取消，请重试。") }
    }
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

    speechRecognizer.queue = .main
    recognize(speechRecognizer)
    var lastMeter = -Double.infinity
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        var sum: Float = 0
        if let channel = buffer.floatChannelData?[0] {
            for index in 0..<Int(buffer.frameLength) { sum += channel[index] * channel[index] }
        }
        let rms = sqrt(sum / Float(max(1, buffer.frameLength)))
        let level = min(1, max(0, Double(rms) * 12))
        requestLock.lock()
        audioTimeline.append(frames: Int(buffer.frameLength), sampleRate: format.sampleRate, level: level)
        request?.append(buffer)
        requestLock.unlock()
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastMeter >= 0.09, buffer.floatChannelData != nil {
            lastMeter = now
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
