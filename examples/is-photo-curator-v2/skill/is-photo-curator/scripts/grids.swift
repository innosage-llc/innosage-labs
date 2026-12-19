import Foundation
import AppKit

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let stateName = CommandLine.arguments.dropFirst().first ?? "scan-v4.json"
let data = try Data(contentsOf: root.appendingPathComponent(stateName))
let state = try JSONSerialization.jsonObject(with: data) as! [String: Any]
let items = (state["items"] as! [[String: Any]]).filter { $0["kind"] as? String == "photo" && $0["preview"] != nil }.sorted {
    let a = ($0["display_time"] as? String ?? "9999") + ($0["path"] as? String ?? "")
    let b = ($1["display_time"] as? String ?? "9999") + ($1["path"] as? String ?? "")
    return a < b
}
let folder = root.appendingPathComponent("grids")
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
let mapping = items.enumerated().map { ["number": $0.offset + 1, "id": $0.element["id"]!, "path": $0.element["path"]!] as [String : Any] }
let cols = 4, rows = 4, width = 360, height = 300
for page in 0..<((items.count + cols * rows - 1) / (cols * rows)) {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: cols * width, pixelsHigh: rows * height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.white.setFill(); NSRect(x:0,y:0,width:cols*width,height:rows*height).fill()
    for slot in 0..<(cols*rows) {
        let index = page * cols * rows + slot
        if index >= items.count { break }
        let x = (slot % cols) * width, y = (rows - 1 - slot / cols) * height
        if let path = items[index]["preview"] as? String, let img = NSImage(contentsOfFile: path) {
            let sz = img.size, scale = min(CGFloat(width - 16) / sz.width, CGFloat(height - 42) / sz.height)
            let w = sz.width * scale, h = sz.height * scale
            img.draw(in: NSRect(x: CGFloat(x)+(CGFloat(width)-w)/2, y: CGFloat(y)+32+(CGFloat(height-42)-h)/2, width:w, height:h))
        }
        else {
            fputs("照片预览无法解码，请检查预览文件。\n", stderr)
            exit(1)
        }
        let filename = URL(fileURLWithPath: items[index]["path"] as! String).lastPathComponent
        let label = "\(index+1) · \(filename)" as NSString
        label.draw(in:NSRect(x:x+8,y:y+5,width:width-16,height:24),withAttributes:[.font:NSFont.systemFont(ofSize:14),.foregroundColor:NSColor.black])
    }
    NSGraphicsContext.restoreGraphicsState()
    let jpg = rep.representation(using:.jpeg, properties:[.compressionFactor:0.85])!
    try jpg.write(to: folder.appendingPathComponent(String(format:"grid-%02d.jpg", page+1)), options:.atomic)
}
try JSONSerialization.data(withJSONObject: mapping, options: [.prettyPrinted, .sortedKeys]).write(to: folder.appendingPathComponent("index.json"), options: .atomic)
print("\(items.count) 张，\((items.count+15)/16) 张预览网格")
