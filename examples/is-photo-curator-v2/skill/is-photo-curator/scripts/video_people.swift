// Optional, local candidate cues. Keep only the movie PTS, face count and largest area.
import AVFoundation
import Vision

guard #available(macOS 13, *), CommandLine.arguments.count == 2 else { exit(2) }
let url = URL(fileURLWithPath: CommandLine.arguments[1])
do {
    let file = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .volumeIsLocalKey])
    guard url.lastPathComponent == "play.mp4", file.isRegularFile == true,
          file.isSymbolicLink == false, file.volumeIsLocal == true else { exit(2) }
    let asset = AVURLAsset(url: url, options: [
        AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue
    ])
    guard let track = try await asset.loadTracks(withMediaType: .video).first else { exit(1) }
    let range = try await track.load(.timeRange)
    let duration = range.duration.seconds
    guard duration.isFinite, duration > 0 else { exit(1) }

    // Batch ascending requests so the decoder can reuse work between samples.
    let count = Int(max(1, min(90, duration.rounded())))
    let times = (0..<count).map { i in
        let offset = (Double(i) + 0.5) * duration / Double(count)
        return range.start + CMTime(seconds: offset, preferredTimescale: 60_000)
    }
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 512, height: 512)
    generator.requestedTimeToleranceBefore = CMTime(seconds: 0.15, preferredTimescale: 600)
    generator.requestedTimeToleranceAfter = generator.requestedTimeToleranceBefore
    var rows: [[Double]] = []
    var seen = Set<Double>()
    for await result in generator.images(for: times) {
        // An empty edit (e.g. audio before video) can have no image at a sample time.
        guard case let .success(_, image, actualTime) = result else { continue }
        let pts = actualTime.seconds
        guard pts.isFinite, pts >= 0, seen.insert(pts).inserted else { continue }
        try autoreleasepool {
            let request = VNDetectFaceRectanglesRequest()
            try VNImageRequestHandler(cgImage: image).perform([request])
            let faces = request.results ?? []
            if let area = faces.map({ $0.boundingBox.width * $0.boundingBox.height }).max() {
                rows.append([pts, Double(faces.count), Double(area)])
            }
        }
    }
    guard !seen.isEmpty else { exit(1) }
    let json = try JSONSerialization.data(withJSONObject: rows.sorted { $0[0] < $1[0] })
    FileHandle.standardOutput.write(json)
} catch {
    exit(1)
}
