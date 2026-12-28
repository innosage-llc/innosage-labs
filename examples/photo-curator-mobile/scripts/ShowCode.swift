// Local operator display. A single-use payload is read from an anonymous pipe.
import AppKit
import CoreImage

let bytes = FileHandle.standardInput.readDataToEndOfFile()
guard bytes.count < 4096, let text = String(data: bytes, encoding: .utf8),
      let data = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
      let endpoint = data["origin"] as? String, let expiry = data["expires"] as? Int,
      let provider = data["provider"] as? String, let filter = CIFilter(name: "CIQRCodeGenerator")
else { exit(1) }
let lifetime = Double(expiry) - Date().timeIntervalSince1970
guard lifetime > 0 && lifetime <= 300 else { exit(1) }

filter.setValue(bytes, forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
guard let image = filter.outputImage else { exit(1) }
let scale = floor(388 / image.extent.width)
let scaled = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
guard let rendered = CIContext().createCGImage(scaled, from: scaled.extent) else { exit(1) }

final class Actions: NSObject, NSWindowDelegate {
    var copied: Int?
    let text: String
    init(_ text: String) { self.text = text }

    @objc func copyOnce(_ sender: NSButton) {
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(text, forType: .string)
        copied = board.changeCount
        sender.title = "Copied · Paste on iPhone"
    }

    func finish() {
        let board = NSPasteboard.general
        if copied == board.changeCount { board.clearContents() }
        NSApp.terminate(nil)
    }

    func windowWillClose(_ notification: Notification) { finish() }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let actions = Actions(text)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 490, height: 610),
                      styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.isReleasedWhenClosed = false
window.delegate = actions
window.title = "Pair your iPhone"
window.sharingType = .none
let stack = NSStackView()
stack.orientation = .vertical
stack.spacing = 12
stack.translatesAutoresizingMaskIntoConstraints = false
let content = window.contentView!
content.addSubview(stack)
NSLayoutConstraint.activate([stack.centerXAnchor.constraint(equalTo: content.centerXAnchor),
                             stack.centerYAnchor.constraint(equalTo: content.centerYAnchor)])
let header = NSTextField(labelWithString: "\(endpoint) · \(provider)")
header.font = .boldSystemFont(ofSize: 16)
stack.addArrangedSubview(header)
let well = NSView()
well.wantsLayer = true
well.layer?.backgroundColor = NSColor.white.cgColor
well.widthAnchor.constraint(equalToConstant: 436).isActive = true
well.heightAnchor.constraint(equalToConstant: 436).isActive = true
let code = NSImageView(image: NSImage(cgImage: rendered, size: scaled.extent.size))
code.setAccessibilityLabel("Single-use pairing code")
code.frame = NSRect(x: (436 - scaled.extent.width) / 2, y: (436 - scaled.extent.height) / 2,
                    width: scaled.extent.width, height: scaled.extent.height)
well.addSubview(code)
stack.addArrangedSubview(well)
let countdown = NSTextField(labelWithString: "One use · Five minutes")
stack.addArrangedSubview(countdown)
stack.addArrangedSubview(NSButton(title: "Copy code for Universal Clipboard", target: actions,
                                 action: #selector(Actions.copyOnce(_:))))
stack.addArrangedSubview(NSTextField(labelWithString: "Only copy on your private devices. Close after pairing."))
Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
    let remaining = Int(Double(expiry) - Date().timeIntervalSince1970)
    if remaining <= 0 { actions.finish() }
    countdown.stringValue = "One use · Expires in \(remaining) seconds"
}
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
app.run()
