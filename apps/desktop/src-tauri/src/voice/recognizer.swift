import Foundation
import Speech
import AVFoundation

let language = CommandLine.arguments.dropFirst().first ?? "zh-CN"
let outputLock = NSLock()
func emit(_ kind: String, _ text: String? = nil, _ level: Double? = nil) {
    var value: [String: Any] = ["kind": kind]
    if let text = text { value["text"] = text }
    if let level = level { value["level"] = level }
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    outputLock.lock()
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
    outputLock.unlock()
}
func emitUtterance(_ text: String, _ utterance: String) {
    guard let data = try? JSONSerialization.data(withJSONObject: ["kind": "utterance", "text": text, "utterance": utterance]) else { return }
    outputLock.lock(); FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10])); outputLock.unlock()
}
var commandCandidate = ""
var commandWork: DispatchWorkItem?
let engine = AVAudioEngine()
var request: SFSpeechAudioBufferRecognitionRequest?
var task: SFSpeechRecognitionTask?
var finishing = false
var completed = false
var transcript = ""
var lastUtterance = ""
var finalConfirmed = false
var tapped = false
func releaseAudio() {
    engine.stop()
    if tapped { engine.inputNode.removeTap(onBus: 0); tapped = false }
}
func finish(_ error: String? = nil) {
    guard !completed else { return }
    completed = true
    releaseAudio()
    if let error = error { emit("error", error) }
    else if let data = try? JSONSerialization.data(withJSONObject: ["kind": "final", "text": transcript, "utterance": lastUtterance, "confirmed": finalConfirmed]) {
        outputLock.lock(); FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10])); outputLock.unlock()
    }
    task?.cancel()
    exit(error == nil ? 0 : 1)
}
func startRecognition() {
    guard !finishing && !completed else { return }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)), recognizer.isAvailable else {
        finish("系统语音识别暂不可用。请检查网络连接，并在系统设置中启用听写。"); return
    }
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0 && format.channelCount > 0 else { finish("没有可用的麦克风。请连接麦克风后重试。"); return }
    let audioRequest = SFSpeechAudioBufferRecognitionRequest()
    audioRequest.shouldReportPartialResults = true
    audioRequest.taskHint = .dictation
    if recognizer.supportsOnDeviceRecognition { audioRequest.requiresOnDeviceRecognition = true }
    request = audioRequest
    task = recognizer.recognitionTask(with: audioRequest) { result, error in
        DispatchQueue.main.async {
            guard !completed else { return }
            if let result = result {
                transcript = result.bestTranscription.formattedString
                emit("partial", transcript)
                let segments = result.bestTranscription.segments
                var lastStart = 0
                if segments.count > 1 {
                    for index in 1..<segments.count {
                        let gap = segments[index].timestamp - segments[index - 1].timestamp - segments[index - 1].duration
                        if gap >= 0.8 { lastStart = segments[index].substringRange.location }
                    }
                }
                let utterance = (transcript as NSString).substring(from: min(lastStart, (transcript as NSString).length))
                lastUtterance = utterance
                let normalized = utterance.replacingOccurrences(of: "[\\s，。！？、,.!?：:;；]", with: "", options: .regularExpression).lowercased()
                let isCommand = ["确认发送", "lumo发送", "lumosend"].contains(normalized)
                if isCommand && !finishing {
                    if result.isFinal { emitUtterance(transcript, utterance) }
                    else if commandCandidate != transcript {
                        commandWork?.cancel(); commandCandidate = transcript
                        let expected = transcript
                        let work = DispatchWorkItem {
                            if !completed && !finishing && transcript == expected { emitUtterance(expected, utterance) }
                        }
                        commandWork = work
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.7, execute: work)
                    }
                } else { commandCandidate = ""; commandWork?.cancel() }
                if result.isFinal { finalConfirmed = true; finish(); return }
            }
            if let error = error {
                // Ending a short or silent recording can return Retry/Corrupt.
                // An explicit stop still completes normally and keeps the draft.
                if finishing { finish() }
                else { finish("语音识别中断：\(error.localizedDescription)。请检查麦克风和系统听写设置后重试。") }
            }
        }
    }
    var lastMeter = Date.distantPast
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        audioRequest.append(buffer)
        let now = Date()
        if now.timeIntervalSince(lastMeter) >= 0.09, let channel = buffer.floatChannelData?[0] {
            lastMeter = now
            var sum: Float = 0
            for index in 0..<Int(buffer.frameLength) { sum += channel[index] * channel[index] }
            let rms = sqrt(sum / Float(max(1, buffer.frameLength)))
            emit("level", nil, min(1, max(0, Double(rms) * 12)))
        }
    }
    tapped = true
    do { engine.prepare(); try engine.start(); emit("ready") }
    catch { finish("无法启动麦克风：\(error.localizedDescription)") }
}
DispatchQueue.global(qos: .userInitiated).async {
    while let command = readLine() {
        DispatchQueue.main.async {
            if command == "cancel" { completed = true; releaseAudio(); task?.cancel(); exit(0) }
            if command == "stop" && !finishing {
                finishing = true
                releaseAudio()
                request?.endAudio()
                if request == nil { finish(); return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 6) { finish() }
            }
        }
    }
    DispatchQueue.main.async { completed = true; releaseAudio(); task?.cancel(); exit(0) }
}
SFSpeechRecognizer.requestAuthorization { status in
    DispatchQueue.main.async {
        guard !finishing && !completed else { return }
        guard status == .authorized else { finish("请在系统设置 → 隐私与安全性 → 语音识别中允许 Lumo。"); return }
        AVCaptureDevice.requestAccess(for: .audio) { allowed in
            DispatchQueue.main.async {
                if allowed { startRecognition() }
                else { finish("麦克风权限未开启。请在系统设置 → 隐私与安全性 → 麦克风中允许 Lumo。") }
            }
        }
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 92) { if !completed { finishing = true; releaseAudio(); request?.endAudio(); DispatchQueue.main.asyncAfter(deadline: .now() + 5) { finish() } } }
RunLoop.main.run()
