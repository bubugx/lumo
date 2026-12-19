import AppKit
import Carbon

final class KeyboardPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}
final class Fixture: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    let search = NSTextField(string: "")
    let note = NSTextField(string: "")
    let password = NSSecureTextField(string: "DO_NOT_READ_SKYDIVE_SECRET")
    let result = NSTextField(labelWithString: "Ready")
    let perfScroll = NSScrollView()
    var originalFrame: NSRect?
    var count = 0
    var renamed = false
    var overlay: NSPanel?
    var secureInput = false
    var lastControl: String?
    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 580, height: 320), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Lumo Skydive Fixture"
        let view = window.contentView!
        for (field, title, y) in [(search, "Search query", 240.0), (note, "Note", 190.0), (password, "Password", 140.0)] {
            field.frame = NSRect(x: 30, y: y, width: 320, height: 30)
            field.setAccessibilityLabel(title)
            view.addSubview(field)
        }
        let button = NSButton(title: "Search", target: self, action: #selector(submit))
        button.frame = NSRect(x: 380, y: 240, width: 120, height: 30)
        view.addSubview(button)
        let activate = NSButton(title: "Activate target", target: self, action: #selector(activateTarget))
        activate.frame = NSRect(x: 380, y: 65, width: 150, height: 28)
        view.addSubview(activate)
        let setting = NSButton(title: "Change execution setting", target: self, action: #selector(changeExecutionSetting))
        setting.frame = NSRect(x: 350, y: 35, width: 220, height: 28)
        view.addSubview(setting)
        let mutate = NSButton(title: "Change target", target: self, action: #selector(changeTarget))
        mutate.frame = NSRect(x: 380, y: 190, width: 150, height: 30)
        view.addSubview(mutate)
        let disable = NSButton(title: "Toggle note", target: self, action: #selector(toggleNote))
        disable.frame = NSRect(x: 380, y: 140, width: 150, height: 30)
        view.addSubview(disable)
        let move = NSButton(title: "Move query", target: self, action: #selector(moveQuery))
        move.frame = NSRect(x: 380, y: 95, width: 150, height: 30)
        view.addSubview(move)
        for (title, action, x) in [("Fixture 0", #selector(perf0), 30.0), ("Fixture 48", #selector(perf48), 180.0), ("Fixture 192", #selector(perf192), 330.0)] {
            let control = NSButton(title: title, target: self, action: action)
            control.frame = NSRect(x: x, y: 25, width: 140, height: 28)
            view.addSubview(control)
        }
        for (title, action, x) in [("Capture focused", #selector(captureFocused), 30.0), ("Capture unfocused", #selector(captureUnfocused), 210.0), ("Capture restore", #selector(captureRestore), 390.0)] {
            let control = NSButton(title: title, target: self, action: action)
            control.frame = NSRect(x: x, y: 0, width: 180, height: 25)
            view.addSubview(control)
        }
        perfScroll.frame = NSRect(x: 20, y: 330, width: 540, height: 350)
        perfScroll.hasVerticalScroller = true
        perfScroll.isHidden = true
        view.addSubview(perfScroll)
        result.frame = NSRect(x: 30, y: 70, width: 520, height: 35)
        result.setAccessibilityLabel("Result")
        view.addSubview(result)
        if Bundle.main.bundleIdentifier?.hasSuffix(".launch") == true {
            window.orderFrontRegardless()
        } else {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
        Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.applyControl()
            guard let path = ProcessInfo.processInfo.environment["SKYDIVE_FIXTURE_PROOF"] else { return }
            let frame = self.window.convertToScreen(self.password.convert(self.password.bounds, to: nil))
            let display = CGDisplayBounds(CGMainDisplayID())
            let state: [String: Any] = ["pid":ProcessInfo.processInfo.processIdentifier,"windows":NSApp.windows.count,"visible":self.window.isVisible,"miniaturized":self.window.isMiniaturized,"key":self.window.isKeyWindow,"active":NSApp.isActive,
                "passwordBounds":[frame.minX,NSScreen.screens[0].frame.maxY-frame.maxY,frame.width,frame.height],
                "displayBounds":[display.minX,display.minY,display.width,display.height]]
            if let data = try? JSONSerialization.data(withJSONObject: state) { try? data.write(to: URL(fileURLWithPath: path + ".window.json"), options: .atomic) }
        }
    }
    func applyControl() {
        guard let path = ProcessInfo.processInfo.environment["SKYDIVE_FIXTURE_CONTROL"],
              let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let command = String(data: data, encoding: .utf8), command != lastControl,
              let options = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }
        lastControl = command
        if let capture = options["capture"] as? String {
            if capture == "restore" { captureRestore() }
            else { prepareCapture(capture == "focused") }
        }
        overlay?.close()
        overlay = nil
        let enable = options["secureInput"] as? Bool ?? false
        if enable != secureInput {
            if enable { EnableSecureEventInput() } else { DisableSecureEventInput() }
            secureInput = enable
        }
        if options["overlay"] as? Bool == true {
            let panel = KeyboardPanel(contentRect: NSRect(x: 400, y: 400, width: 300, height: 100), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.level = NSWindow.Level(rawValue: options["level"] as? Int ?? 1000)
            panel.isReleasedWhenClosed = false
            let field = NSSecureTextField(string: "OWNED_OVERLAY_SECRET")
            field.frame = NSRect(x: 20, y: 30, width: 240, height: 30)
            panel.contentView?.addSubview(field)
            panel.hidesOnDeactivate = false
            panel.orderFrontRegardless()
            panel.makeKey()
            panel.makeFirstResponder(field)
            overlay = panel
        }
        if let data = try? JSONSerialization.data(withJSONObject: ["nonce": options["nonce"] ?? "", "overlayVisible": overlay?.isVisible ?? false, "key": overlay?.isKeyWindow ?? false, "secureInput": secureInput, "systemSecureInput": IsSecureEventInputEnabled(), "active": NSApp.isActive, "frontmostPid": NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0, "pid": ProcessInfo.processInfo.processIdentifier, "count": count]) {
            try? data.write(to: URL(fileURLWithPath: path + ".receipt.json"), options: .atomic)
        }
    }
    func applicationWillTerminate(_ notification: Notification) {
        if secureInput { DisableSecureEventInput() }
    }
    @objc func captureFocused() { prepareCapture(true) }
    @objc func changeExecutionSetting() {
        guard let root = ProcessInfo.processInfo.environment["SKYDIVE_QA_STATE"] else { return }
        let file = URL(fileURLWithPath: root).appendingPathComponent("workspace.json")
        guard let data = try? Data(contentsOf: file),
              var state = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              var plugins = state["plugins"] as? [[String: Any]],
              let index = plugins.firstIndex(where: { $0["id"] as? String == "lumo.skydive" }) else { return }
        var settings = plugins[index]["settings"] as? [String: Any] ?? [:]
        settings["backgroundOnlyRevision"] = UUID().uuidString
        plugins[index]["settings"] = settings
        state["plugins"] = plugins
        if let updated = try? JSONSerialization.data(withJSONObject: state) { try? updated.write(to: file, options: .atomic) }
    }
    @objc func activateTarget() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func captureUnfocused() { prepareCapture(false) }
    func prepareCapture(_ focused: Bool) {
        if originalFrame == nil { originalFrame = window.frame }
        window.styleMask = [.borderless]
        window.level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 1)
        window.backgroundColor = .white
        window.setFrame(NSScreen.screens[0].frame, display: true)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        window.makeFirstResponder(focused ? password : search)
        let frame = window.convertToScreen(password.convert(password.bounds, to: nil))
        let screen = CGDisplayBounds(CGMainDisplayID())
        let proof: [String: Any] = ["focused":focused,"passwordBounds":[frame.minX,NSScreen.screens[0].frame.maxY-frame.maxY,frame.width,frame.height],"displayBounds":[screen.minX,screen.minY,screen.width,screen.height]]
        if let path = ProcessInfo.processInfo.environment["SKYDIVE_FIXTURE_PROOF"], let data = try? JSONSerialization.data(withJSONObject: proof) {
            try? data.write(to: URL(fileURLWithPath: path + ".capture.json"), options: .atomic)
        }
    }
    @objc func captureRestore() {
        window.styleMask = [.titled, .closable]
        window.level = .normal
        window.backgroundColor = .windowBackgroundColor
        if let frame = originalFrame { window.setFrame(frame, display: true) }
        originalFrame = nil
        window.makeFirstResponder(search)
    }
    @objc func perf0() { configurePerf(0) }
    @objc func perf48() { configurePerf(48) }
    @objc func perf192() { configurePerf(192) }
    func configurePerf(_ fields: Int) {
        perfScroll.isHidden = fields == 0
        window.setContentSize(NSSize(width: 580, height: fields == 0 ? 320 : 710))
        let document = NSView(frame: NSRect(x: 0, y: 0, width: 500, height: max(350, fields * 26)))
        for i in 0..<fields {
            let field = NSTextField(string: "payload[\(i)] " + String(repeating: "x", count: 1200))
            field.frame = NSRect(x: 8, y: i * 26, width: 450, height: 24)
            field.setAccessibilityLabel("Perf field \(i)")
            field.setAccessibilityIdentifier("perf-field-\(i)")
            document.addSubview(field)
        }
        perfScroll.documentView = document
    }
    @objc func changeTarget() {
        renamed.toggle()
        search.setAccessibilityLabel(renamed ? "Changed query" : "Search query")
    }
    @objc func moveQuery() { search.frame.origin.x = search.frame.origin.x == 30 ? 48 : 30 }
    @objc func toggleNote() { note.isEnabled.toggle() }
    @objc func submit() {
        count += 1
        result.stringValue = "Results for \(search.stringValue) | \(note.stringValue) | \(count)"
        let proof: [String: Any] = ["search":search.stringValue,"note":note.stringValue,"count":count,"result":result.stringValue]
        if let path = ProcessInfo.processInfo.environment["SKYDIVE_FIXTURE_PROOF"], let data = try? JSONSerialization.data(withJSONObject: proof) {
            try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
        }
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = Fixture()
app.delegate = fixture
app.run()
