import AppKit
import WebKit
import ScreenCaptureKit
import Darwin

let library = dlopen(CommandLine.arguments[2], RTLD_NOW)!
let alignNative = unsafeBitCast(dlsym(library, "align_native"), to: (@convention(c) (UnsafeRawPointer) -> Void).self)
let output = CommandLine.arguments[3]

final class Verify: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var samples: [[String: Any]] = []
    var webResult: Any = NSNull()
    var finished = false
    var testing = false

    func align() { alignNative(UnsafeRawPointer(Unmanaged.passUnretained(window).toOpaque())) }

    func sample(_ phase: String) {
        let content = window.contentView!
        let centers = [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].map { kind -> Double in
            let button = window.standardWindowButton(kind)!
            let frame = button.convert(button.bounds, to: content)
            return content.isFlipped ? frame.midY : content.bounds.height - frame.midY
        }
        samples.append(["phase": phase, "width": content.bounds.width, "height": content.bounds.height, "centers": centers])
    }

    func windowDidResize(_ notification: Notification) { align(); sample("resize-event") }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        window = NSWindow(contentRect: NSRect(x: 80, y: 100, width: 1440, height: 940), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Lumo Device Session and Titlebar QA"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.delegate = self
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(self, name: "qa")
        web = WKWebView(frame: window.contentView!.bounds, configuration: configuration)
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        window.contentView!.addSubview(web)
        align()
        window.makeKeyAndOrderFront(nil)
        web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
        DispatchQueue.main.asyncAfter(deadline: .now() + 45) {
            if !self.finished { self.finish(error: "Native WebView verification timed out") }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if testing { return }; testing = true
        let js = #"(async()=>{const wait=ms=>new Promise(r=>setTimeout(r,ms));const checks=[];try{for(let n=0;!window.sessionQA&&n<200;n++)await wait(30);for(const id of ['local','remote-a','remote-b','local']){window.sessionQA.open(id);const marker=id==='local'?'本机':id==='remote-a'?'Mac 工作站':'Windows 工作站';let node;for(let n=0;n<200;n++){node=[...document.querySelectorAll('.workbench > .conversation')].find(e=>e.getBoundingClientRect().height>0&&[...e.querySelectorAll('.markdown h1')].some(h=>h.textContent===marker+' 39'));if(node)break;await wait(30);}if(!node)throw Error(id+' not rendered');await wait(150);const scroll=node.querySelector('.conversation-scroll');const visible=[...node.querySelectorAll('.markdown')].filter(e=>{const r=e.getBoundingClientRect(),s=scroll.getBoundingClientRect();return r.bottom>s.top&&r.top<s.bottom});if(visible.some(e=>e.querySelector('.markdown-pending')?.textContent))throw Error(id+' unformatted visible Markdown');if(!visible.some(e=>e.querySelector('table')&&e.querySelector('pre code')))throw Error(id+' missing formatted content');const gap=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight;if(gap>3)throw Error(id+' bottom gap '+gap);checks.push({id,formatted:true,bottomGap:gap});}window.webkit.messageHandlers.qa.postMessage({passed:true,checks});}catch(error){window.webkit.messageHandlers.qa.postMessage({passed:false,error:String(error),checks})}})()"#
        web.evaluateJavaScript("void " + js, completionHandler: { _, error in
            if let error = error { self.finish(error: String(describing: error)) }
        })
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        webResult = message.body
        guard (message.body as? [String: Any])?["passed"] as? Bool == true else {
            finish(error: "WebView checks failed"); return
        }
        var tick = 0
        Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { timer in
            let widths: [CGFloat] = [1050, 1120, 1280, 1440, 1600, 1480, 1200, 1050]
            let width = widths[tick % widths.count]
            self.window.setContentSize(NSSize(width: width, height: width < 1200 ? 700 : 940))
            self.window.displayIfNeeded()
            self.sample("after-redraw")
            tick += 1
            if tick == 64 {
                timer.invalidate()
                Task { @MainActor in
                    do {
                        try await self.capture("04-native-window-narrow.png")
                        self.window.setContentSize(NSSize(width: 1440, height: 940))
                        self.window.displayIfNeeded()
                        try await Task.sleep(nanoseconds: 300_000_000)
                        self.sample("final-wide")
                        try await self.capture("05-native-window-wide.png")
                        self.finish(error: nil)
                    } catch { self.finish(error: String(describing: error)) }
                }
            }
        }
    }

    @MainActor func capture(_ name: String) async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let target = content.windows.first(where: { $0.windowID == CGWindowID(window.windowNumber) }) else {
            throw NSError(domain: "NativeCapture", code: 1)
        }
        let configuration = SCStreamConfiguration()
        configuration.width = Int(target.frame.width) * 2
        configuration.height = Int(target.frame.height) * 2
        configuration.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: target), configuration: configuration)
        let bitmap = NSBitmapImageRep(cgImage: image)
        try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output + "/" + name))
    }

    func finish(error: String?) {
        guard !finished else { return }; finished = true
        let maximum = samples.flatMap { ($0["centers"] as? [Double]) ?? [] }.map { abs($0 - 24) }.max() ?? 999
        let result: [String: Any] = ["passed": error == nil && maximum < 0.5, "error": error as Any? ?? NSNull(), "maxCenterDeviation": maximum, "nativeSamples": samples, "webView": webResult, "productionAlignmentBody": true, "syntheticRemoteTransport": true]
        if let data = try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: URL(fileURLWithPath: output + "/native-window-verification.json"))
        }
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = Verify()
app.delegate = delegate
app.run()
