// Real macOS pointer input for the isolated task-board QA window.
import AppKit
import ApplicationServices

if CommandLine.arguments.count == 3, CommandLine.arguments[2] == "--activate",
   let pid = Int32(CommandLine.arguments[1]),
   let app = NSRunningApplication(processIdentifier: pid) {
    app.activate(options: [.activateAllWindows])
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.4))
    exit(0)
}

if CommandLine.arguments.count == 3, CommandLine.arguments[2] == "--window",
   let pid = Int32(CommandLine.arguments[1]),
   let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
   let window = windows.first(where: { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }),
   let id = window[kCGWindowNumber as String] {
    print(id)
    exit(0)
}

if CommandLine.arguments.count == 3, ["--key-enter", "--key-escape", "--key-tab", "--key-space", "--cancel-picker"].contains(CommandLine.arguments[2]),
   let pid = Int32(CommandLine.arguments[1]),
   let app = NSRunningApplication(processIdentifier: pid) {
    app.activate(options: [])
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.2))
    let cancelPicker = CommandLine.arguments[2] == "--cancel-picker"
    let key: CGKeyCode = cancelPicker || CommandLine.arguments[2] == "--key-escape" ? 53 : CommandLine.arguments[2] == "--key-tab" ? 48 : CommandLine.arguments[2] == "--key-space" ? 49 : 36
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)!
        // NSOpenPanel receives keyboard input through its native modal loop.
        if cancelPicker { event.post(tap: .cghidEventTap) }
        else { event.postToPid(pid) }
        Thread.sleep(forTimeInterval: 0.1)
    }
    exit(0)
}

if CommandLine.arguments.count == 4, CommandLine.arguments[2] == "--choose-file",
   let pid = Int32(CommandLine.arguments[1]),
   let app = NSRunningApplication(processIdentifier: pid) {
    func activate() {
        app.activate(options: [.activateAllWindows])
        let deadline = Date(timeIntervalSinceNow: 3)
        while NSWorkspace.shared.frontmostApplication?.processIdentifier != pid && Date() < deadline {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
    }
    activate()
    func key(_ code: CGKeyCode, flags: CGEventFlags = []) {
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!
            event.flags = flags
            event.post(tap: .cghidEventTap)
            Thread.sleep(forTimeInterval: 0.12)
        }
    }
    func modifier(_ code: CGKeyCode, down: Bool, flags: CGEventFlags) {
        let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!
        event.flags = flags
        event.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.12)
    }
    let application = AXUIElementCreateApplication(pid)
    var targetInput: AXUIElement?
    for _ in 0..<3 {
        activate()
        modifier(55, down: true, flags: .maskCommand)
        modifier(56, down: true, flags: [.maskCommand, .maskShift])
        key(5, flags: [.maskCommand, .maskShift])
        modifier(56, down: false, flags: .maskCommand)
        modifier(55, down: false, flags: [])
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.8))
        var focused: CFTypeRef?
        AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute as CFString, &focused)
        if let focused = focused {
            let candidate = focused as! AXUIElement
            var role: CFTypeRef?
            AXUIElementCopyAttributeValue(candidate, kAXRoleAttribute as CFString, &role)
            if ["AXTextField", "AXComboBox"].contains(role as? String ?? "") {
                targetInput = candidate
                break
            }
        }
    }
    guard let input = targetInput else {
        fputs("Native go-to-file input is not editable\n", stderr)
        exit(2)
    }
    guard AXUIElementSetAttributeValue(input, kAXValueAttribute as CFString, CommandLine.arguments[3] as CFString) == .success else { fatalError("Could not fill native file path") }
    Thread.sleep(forTimeInterval: 0.5)
    key(36)
    Thread.sleep(forTimeInterval: 0.8)
    key(36)
    print("Selected file in isolated task composer native picker")
    exit(0)
}

guard [6, 7].contains(CommandLine.arguments.count),
      let pid = Int32(CommandLine.arguments[1]),
      let x = Double(CommandLine.arguments[2]),
      let y = Double(CommandLine.arguments[3]),
      let endX = Double(CommandLine.arguments[4]),
      let endY = Double(CommandLine.arguments[5]),
      let app = NSRunningApplication(processIdentifier: pid) else {
    fatalError("Expected isolated QA PID and four screen coordinates")
}
guard CGPreflightPostEventAccess() else {
    fatalError("Native pointer QA requires existing Accessibility permission")
}
app.activate(options: [])
Thread.sleep(forTimeInterval: 0.3)
func post(_ type: CGEventType, _ px: Double, _ py: Double) {
    CGEvent(mouseEventSource: nil, mouseType: type,
            mouseCursorPosition: CGPoint(x: px, y: py), mouseButton: .left)!
        .post(tap: .cghidEventTap)
}
post(.mouseMoved, x, y)
post(.leftMouseDown, x, y)
for step in 1...30 {
    let progress = Double(step) / 30
    post(.leftMouseDragged, x + (endX - x) * progress, y + (endY - y) * progress)
    Thread.sleep(forTimeInterval: 0.02)
}
if ["--hold", "--hold-cancel"].contains(CommandLine.arguments.last ?? "") {
    Thread.sleep(forTimeInterval: 4)
}
if ["--cancel", "--hold-cancel"].contains(CommandLine.arguments.last ?? "") {
    CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: true)!.post(tap: .cghidEventTap)
    CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: false)!.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.1)
}
post(.leftMouseUp, endX, endY)
print("Native pointer drag delivered to isolated QA app")
