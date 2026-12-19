// Drag real file URLs through AppKit into the isolated project editor.
import AppKit
import ApplicationServices

guard CommandLine.arguments.count >= 5,
      let targetX = Double(CommandLine.arguments[1]),
      let targetY = Double(CommandLine.arguments[2]),
      CGPreflightPostEventAccess() else {
    fatalError("Expected target coordinates, hold duration and local paths; Accessibility access is required")
}
let hold = Double(CommandLine.arguments[3]) ?? 0.5
let paths = Array(CommandLine.arguments.dropFirst(4))
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

final class FileSource: NSView, NSDraggingSource {
    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        dirtyRect.fill()
        ("Lumo QA\nDrag local files" as NSString).draw(at: NSPoint(x: 15, y: 25), withAttributes: [.foregroundColor: NSColor.labelColor])
    }
    override func mouseDown(with event: NSEvent) {
        let items = paths.enumerated().map { index, path in
            let item = NSDraggingItem(pasteboardWriter: NSURL(fileURLWithPath: path))
            item.setDraggingFrame(NSRect(x: 15 + index % 5 * 4, y: 15, width: 32, height: 32), contents: NSWorkspace.shared.icon(forFile: path))
            return item
        }
        beginDraggingSession(with: items, event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
    func draggingSession(_ session: NSDraggingSession, endedAt point: NSPoint, operation: NSDragOperation) {
        print("Native file drop operation: \(operation.rawValue)")
        fflush(stdout)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { exit(operation.isEmpty ? 2 : 0) }
    }
}

let screen = NSScreen.screens[0].frame
let frame = NSRect(x: screen.minX + 25, y: screen.maxY - 220, width: 170, height: 100)
let window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
window.title = "Lumo QA file source"
window.contentView = FileSource(frame: NSRect(origin: .zero, size: frame.size))
window.level = .floating
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
let start = CGPoint(x: frame.midX, y: screen.maxY - frame.midY)
let end = CGPoint(x: targetX, y: targetY)
func post(_ type: CGEventType, _ point: CGPoint) {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)!.post(tap: .cghidEventTap)
}
DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) {
    post(.mouseMoved, start)
    post(.leftMouseDown, start)
    Thread.sleep(forTimeInterval: 0.15)
    for step in 1...40 {
        let t = Double(step) / 40
        post(.leftMouseDragged, CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t))
        Thread.sleep(forTimeInterval: 0.025)
    }
    Thread.sleep(forTimeInterval: hold)
    post(.leftMouseUp, end)
}
DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
    fputs("Native file drop timed out\n", stderr)
    exit(3)
}
app.run()
