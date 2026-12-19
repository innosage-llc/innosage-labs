import AppKit
import Foundation

// Alpha artwork over the actual first shot, using native CJK fallback on macOS.
let args = CommandLine.arguments
guard args.count == 5, let pixels = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1920,
      pixelsHigh: 1080, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: pixels) else {exit(1)}
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
NSColor.clear.setFill()
NSBezierPath(rect: NSRect(x:0,y:0,width:1920,height:1080)).fill()
let reel = args[1] == "reel", memory = args[1] == "memory"
let ink = NSColor(srgbRed:0.06,green:0.17,blue:0.14,alpha:1)
let yellow = NSColor(srgbRed:1,green:0.89,blue:0.22,alpha:1)
func label(_ text:String, _ size:CGFloat, _ color:NSColor) -> NSAttributedString {
    let face = memory ? "Songti SC" : "Kaiti SC"
    let font = reel ? NSFont.boldSystemFont(ofSize:size) :
        (NSFont(name:face,size:size) ?? NSFont.systemFont(ofSize:size,weight:.medium))
    return NSAttributedString(string:text,attributes:[.font:font,.foregroundColor:color])
}
let stamp = label(args[3],35,.white)
var size:CGFloat = memory ? 114 : (reel ? 100 : 86)
let limit:CGFloat = memory ? 1560 : 1240
var short = String(args[4].prefix(48))
var title = label(short,size,reel ? ink : .white)
while title.size().width > limit && size > 54 {
    size -= 4
    title = label(short,size,reel ? ink : .white)
}
while title.size().width > limit && !short.isEmpty {
    short.removeLast()
    title = label(short+"…",size,reel ? ink : .white)
}
func rect(_ x:CGFloat,_ y:CGFloat,_ width:CGFloat,_ height:CGFloat,_ color:NSColor) {
    color.setFill()
    NSBezierPath(rect:NSRect(x:x,y:y,width:width,height:height)).fill()
}
if reel {
    if !args[3].isEmpty {
        rect(117,360,stamp.size().width+47,67,ink)
        stamp.draw(at:NSPoint(x:140,y:393-stamp.size().height/2))
    }
    rect(117,206,title.size().width+78,154,yellow)
    rect(209+title.size().width,206,16,154,yellow)
    title.draw(at:NSPoint(x:156,y:283-title.size().height/2))
} else {
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.85)
    shadow.shadowBlurRadius = 7
    shadow.shadowOffset = NSSize(width:1,height:-2)
    shadow.set()
    let x:CGFloat = memory ? 960-title.size().width/2 : 108
    title.draw(at:NSPoint(x:x,y:(memory ? 572 : 880)-title.size().height/2))
    stamp.draw(at:NSPoint(x:memory ? 960-stamp.size().width/2 : 112,
                          y:(memory ? 453 : 964)-stamp.size().height/2))
    if !memory {rect(112,817,min(460,title.size().width),5,yellow)}
}
context.flushGraphics()
NSGraphicsContext.restoreGraphicsState()
guard let data = pixels.representation(using:.png,properties:[:]) else {exit(1)}
try data.write(to:URL(fileURLWithPath:args[2]))
