// Record only the isolated QA window with ScreenCaptureKit; stdin "stop" ends capture.
import AppKit
import ScreenCaptureKit
import AVFoundation

final class WindowRecorder: NSObject, SCStreamOutput, @unchecked Sendable {
    let writer: AVAssetWriter
    let input: AVAssetWriterInput
    var started = false
    init(path: String, width: Int, height: Int) throws {
        writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: path), fileType: .mov)
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height])
        input.expectsMediaDataInRealTime = true
        writer.add(input)
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid,
              let info = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = info.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue else { return }
        if !started {
            guard writer.startWriting() else { return }
            writer.startSession(atSourceTime: CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
            started = true
        }
        if input.isReadyForMoreMediaData { _ = input.append(sampleBuffer) }
    }
}

@main struct Capture {
    static func main() async throws {
        guard CommandLine.arguments.count == 3, let pid = pid_t(CommandLine.arguments[1]) else { fatalError("Expected QA PID and movie path") }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { $0.owningApplication?.processID == pid && $0.windowLayer == 0 }) else { fatalError("QA window not found") }
        NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
        let config = SCStreamConfiguration()
        config.width = Int(window.frame.width) * 2
        config.height = Int(window.frame.height) * 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
        config.showsCursor = false
        let recorder = try WindowRecorder(path: CommandLine.arguments[2], width: config.width, height: config.height)
        let queue = DispatchQueue(label: "lumo.qa.window-record")
        let stream = SCStream(filter: SCContentFilter(desktopIndependentWindow: window), configuration: config, delegate: nil)
        try stream.addStreamOutput(recorder, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        print("READY"); fflush(stdout)
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async { _ = readLine(); done.resume() }
        }
        // ScreenCaptureKit can already have stopped the stream after a window
        // refresh. Always close the writer so captured frames stay readable.
        do { try await stream.stopCapture() }
        catch { fputs("Capture stream ended: \(error)\n", stderr) }
        queue.sync { recorder.input.markAsFinished() }
        await recorder.writer.finishWriting()
        guard recorder.started && recorder.writer.status == .completed else { fatalError("Window recording failed: \(String(describing: recorder.writer.error))") }
        print("SAVED")
    }
}
