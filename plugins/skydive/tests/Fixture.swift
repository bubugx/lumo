import AppKit

final class Fixture: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    let search = NSTextField(string: "")
    let note = NSTextField(string: "")
    let password = NSSecureTextField(string: "DO_NOT_READ_SKYDIVE_SECRET")
    let result = NSTextField(labelWithString: "Ready")
    var count = 0
    var renamed = false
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
        let mutate = NSButton(title: "Change target", target: self, action: #selector(changeTarget))
        mutate.frame = NSRect(x: 380, y: 190, width: 150, height: 30)
        view.addSubview(mutate)
        let disable = NSButton(title: "Toggle note", target: self, action: #selector(toggleNote))
        disable.frame = NSRect(x: 380, y: 140, width: 150, height: 30)
        view.addSubview(disable)
        result.frame = NSRect(x: 30, y: 70, width: 520, height: 35)
        result.setAccessibilityLabel("Result")
        view.addSubview(result)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func changeTarget() {
        renamed.toggle()
        search.setAccessibilityLabel(renamed ? "Changed query" : "Search query")
    }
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
