// Inspect the actual native recording; no generated or reconstructed frames.
import AppKit
import AVFoundation
import ImageIO

guard CommandLine.arguments.count == 3 else { fatalError("Expected recording and output directory") }
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let asset = AVURLAsset(url: source)
let duration = CMTimeGetSeconds(asset.duration)
guard duration.isFinite && duration > 0, let track = asset.tracks(withMediaType: .video).first else { fatalError("Recording has no video") }
let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
generator.requestedTimeToleranceBefore = .zero
generator.requestedTimeToleranceAfter = .zero
let samples = Int(ceil(duration * 30))
var records: [[String: Any]] = []
for index in 0..<samples {
    let second = min(Double(index) / 30, duration - 0.02)
    var actual = CMTime.zero
    let frame = try generator.copyCGImage(at: CMTime(seconds: second, preferredTimescale: 600), actualTime: &actual)
    let name = String(format: "frame-%04d.jpg", index)
    let destination = CGImageDestinationCreateWithURL(output.appendingPathComponent(name) as CFURL, "public.jpeg" as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, frame, [kCGImageDestinationLossyCompressionQuality: 0.7] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { fatalError("Cannot save native frame") }
    records.append(["file": name, "second": CMTimeGetSeconds(actual)])
}
let metadata: [String: Any] = ["source": source.path, "duration": duration, "nominalFrameRate": track.nominalFrameRate, "size": [track.naturalSize.width, track.naturalSize.height], "sampleRate": 30, "frames": records]
try JSONSerialization.data(withJSONObject: metadata, options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent("frames.json"))
print("Verified native video: \(duration) seconds, \(track.naturalSize), \(track.nominalFrameRate) fps; \(samples) frames extracted")
