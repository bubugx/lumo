// Owned test sessions only: observe focus, cursor, clipboard count and foreground window.
import AppKit

func state() -> [String: Any] {
    let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let frontWindow = windows.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
    let mouse = NSEvent.mouseLocation
    return ["frontmostPid": pid, "cursor": [mouse.x, mouse.y], "clipboardCount": NSPasteboard.general.changeCount, "window": frontWindow?[kCGWindowNumber as String] ?? 0, "bounds": frontWindow?[kCGWindowBounds as String] ?? [:]]
}
func send(_ value: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), let text = String(data: data, encoding: .utf8) { print(text); fflush(stdout) }
}
let baseline = state()
var samples = 0
var changed = Set<String>()
var activations = 0
let observer = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { _ in activations += 1 }
let timer = Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { _ in
    samples += 1
    let current = state()
    for key in baseline.keys {
        let lhs = try? JSONSerialization.data(withJSONObject: ["v": baseline[key]!], options: [.sortedKeys])
        let rhs = try? JSONSerialization.data(withJSONObject: ["v": current[key]!], options: [.sortedKeys])
        if lhs != rhs { changed.insert(key) }
    }
}
send(["ready": true, "baseline": baseline])
DispatchQueue.global().async {
    while let command = readLine() {
        if command == "stop" {
            DispatchQueue.main.async {
                timer.invalidate()
                send(["samples": samples, "intervalMs": 20, "changed": changed.sorted(), "activations": activations, "baseline": baseline, "final": state()])
                NSWorkspace.shared.notificationCenter.removeObserver(observer)
                exit(0)
            }
            return
        }
    }
    // The parent disappeared without requesting a final window sample.
    exit(1)
}
RunLoop.main.run()
