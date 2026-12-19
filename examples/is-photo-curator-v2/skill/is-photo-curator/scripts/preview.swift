import Foundation
import ImageIO
import CoreGraphics
import UniformTypeIdentifiers

guard CommandLine.arguments.count == 3 else { exit(2) }
let input = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2])
guard let source = CGImageSourceCreateWithURL(input as CFURL, nil),
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 1200
      ] as CFDictionary),
      let dest = CGImageDestinationCreateWithURL(output as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
else { fputs("图片读取失败\n", stderr); exit(1) }
CGImageDestinationAddImage(dest, thumb, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
guard CGImageDestinationFinalize(dest) else { exit(1) }
let exif = properties[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:]
let tiff = properties[kCGImagePropertyTIFFDictionary] as? [CFString: Any] ?? [:]
let date = exif[kCGImagePropertyExifDateTimeOriginal] as? String ?? tiff[kCGImagePropertyTIFFDateTime] as? String ?? ""
var bits: UInt64 = 0
var pixels = [UInt8](repeating: 0, count: 9 * 8)
pixels.withUnsafeMutableBytes { buffer in
    guard let ctx = CGContext(data: buffer.baseAddress, width: 9, height: 8, bitsPerComponent: 8, bytesPerRow: 9, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { exit(1) }
    ctx.interpolationQuality = .high
    ctx.draw(thumb, in: CGRect(x: 0, y: 0, width: 9, height: 8))
    ctx.flush()
    for y in 0..<8 { for x in 0..<8 { bits = (bits << 1) | (buffer[y*9+x] > buffer[y*9+x+1] ? 1 : 0) } }
}
let maker = properties[kCGImagePropertyMakerAppleDictionary] as? [String: Any] ?? [:]
let assetID = maker["17"] as? String ?? ""
var result: [String: Any] = [
    "width": properties[kCGImagePropertyPixelWidth] ?? 0,
    "height": properties[kCGImagePropertyPixelHeight] ?? 0,
    "captured": date,
    "dhash": String(format: "%016llx", bits),
    "luma_range": Int(pixels.max() ?? 0) - Int(pixels.min() ?? 0),
    "asset_id": assetID
]
if let gps = properties[kCGImagePropertyGPSDictionary] as? [CFString: Any],
   let rawLat = (gps[kCGImagePropertyGPSLatitude] as? NSNumber)?.doubleValue,
   let rawLon = (gps[kCGImagePropertyGPSLongitude] as? NSNumber)?.doubleValue,
   rawLat.isFinite, rawLon.isFinite, abs(rawLat) <= 90, abs(rawLon) <= 180 {
    let latRef = (gps[kCGImagePropertyGPSLatitudeRef] as? String ?? "N").uppercased()
    let lonRef = (gps[kCGImagePropertyGPSLongitudeRef] as? String ?? "E").uppercased()
    let lat = (latRef == "S" ? -abs(rawLat) : abs(rawLat))
    let lon = (lonRef == "W" ? -abs(rawLon) : abs(rawLon))
    if !(lat == 0 && lon == 0) {
        result["gps"] = [
            "lat": (lat * 1_000_000).rounded() / 1_000_000,
            "lon": (lon * 1_000_000).rounded() / 1_000_000
        ]
    }
}
let json = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
print(String(decoding: json, as: UTF8.self))
