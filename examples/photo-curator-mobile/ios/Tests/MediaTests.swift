import XCTest
import AVFoundation
import ImageIO
import Photos
import UniformTypeIdentifiers
@testable import Weekend

#if targetEnvironment(simulator)
final class MediaTests: XCTestCase {
    func testGeneratedEvidenceAndOutput() async throws {
        let catalog = try Fixture.load()
        let entries = catalog.items
        XCTAssertTrue([11, 12, 110].contains(entries.count))
        let still = entries[0], live = entries[4], video = entries[9]
        let preview = Request(id: "r1", asset: still.id, kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        let media = Media()
        let jpeg = try await media.evidence(preview, from: still, audio: false)[0]
        let previewImage = try checkJPEG(jpeg, max: 320)
        let full = Request(id: "full", asset: still.id, kind: .detail, timesMs: [], startMs: 0, endMs: 0)
        let fullBytes = try await media.evidence(full, from: still, audio: false)[0]
        let fullImage = try checkJPEG(fullBytes, max: 1280)
        XCTAssertGreaterThan(fullImage.width, previewImage.width)
        XCTAssertNotEqual(jpeg, try Data(contentsOf: XCTUnwrap(still.fileURL)))
        let crop = Request(id: "r2", asset: still.id, kind: .detail, timesMs: [], startMs: 0,
                           endMs: 0, crop: [0, 0, 0.25, 0.25])
        let detail = try await media.evidence(crop, from: still, audio: false)[0]
        let detailImage = try checkJPEG(detail, max: 1280)
        XCTAssertLessThanOrEqual(detailImage.width, 120)

        let frames = Request(id: "r3", asset: live.id, kind: .frames, timesMs: [0, 900, 1999],
                             startMs: 0, endMs: 0)
        let images = try await media.evidence(frames, from: live, audio: false)
        XCTAssertEqual(images.count, 3)
        for frame in images { try checkJPEG(frame, max: 320) }
        // The 5 fps take displays a frame from 200 ms at 300 ms. Begin sampling
        // on the first presentation inside the approved interval instead.
        let clip = Request(id: "r4", asset: video.id, kind: .clip, timesMs: [400, 650, 850],
                           startMs: 300, endMs: 900)
        let (observed, samples) = try await media.sample(clip, from: video, audio: false)
        XCTAssertEqual(observed.timesMs, [400, 600, 800])
        XCTAssertEqual(samples.count, 3)
        for times in [[0, 1, 2], [1, 500, 1200]] {
            let boundary = Request(id: "boundary", asset: video.id, kind: .clip, timesMs: times,
                                   startMs: times[0], endMs: 2000)
            do {
                _ = try await media.evidence(boundary, from: video, audio: false)
                XCTFail("A frame from outside the clip or a repeated observation was accepted")
            } catch Failure.insufficientFrames {}
        }
        let sound = Request(id: "r5", asset: video.id, kind: .audio, timesMs: [], startMs: 300, endMs: 800)
        do {
            _ = try await media.evidence(sound, from: video, audio: false)
            XCTFail("Sent audio without permission")
        } catch Failure.unsafe {}
        let pcm = try await media.evidence(sound, from: video, audio: true)
        XCTAssertEqual(pcm[0].count, 16_000)
        let pick = Decision(asset: video.id, event: "Park", scene: "Test", reason: "Action",
                            pick: true, locked: false, evidence: ["r4"], startMs: 1000, endMs: 2500, quality: [])
        let output = try await media.export([(video, pick), (live, nil)])
        defer { output.remove() }
        XCTAssertEqual(output.urls.count, 3)
        let length = try await AVURLAsset(url: output.urls[0]).load(.duration)
        XCTAssertEqual(length.seconds, 1.5, accuracy: 0.1)
        output.remove()
        XCTAssertFalse(FileManager.default.fileExists(atPath: output.urls[0].path))
    }

    @discardableResult
    private func checkJPEG(_ data: Data, max: Int) throws -> CGImage {
        XCTAssertLessThanOrEqual(data.count, (max <= 320 ? 192 : 512) * 1024)
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        let fields = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        XCTAssertNil(fields?[kCGImagePropertyGPSDictionary])
        XCTAssertNil(fields?[kCGImagePropertyExifDictionary])
        XCTAssertNil(fields?[kCGImagePropertyTIFFDictionary])
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertLessThanOrEqual(Swift.max(image.width, image.height), max)
        return image
    }

    func testRealPhotoKitAndOrientation() async throws {
        // Run only on the empty simulator provisioned by the harness.
        guard Fixture.isProvisioned else { throw Failure.unsafe }
        XCTAssertEqual(PHPhotoLibrary.authorizationStatus(for: .readWrite), .authorized)
        let jpeg = try Data(contentsOf: XCTUnwrap(try Fixture.load().items[0].fileURL))
        let image = try checkJPEGSource(jpeg)
        let bytes = NSMutableData()
        let target = try XCTUnwrap(CGImageDestinationCreateWithData(bytes, UTType.heic.identifier as CFString, 1, nil))
        let props: [CFString: Any] = [kCGImagePropertyOrientation: 6, kCGImagePropertyGPSDictionary:
            [kCGImagePropertyGPSLatitude: 1.0, kCGImagePropertyGPSLatitudeRef: "N"]]
        CGImageDestinationAddImage(target, image, props as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(target))
        let dates = WeekendRange.last()
        let movie = try XCTUnwrap(try Fixture.load().items[5].fileURL)
        let imageData = bytes as Data
        try await PHPhotoLibrary.shared().performChanges {
            let add = PHAssetCreationRequest.forAsset()
            add.creationDate = dates.start.addingTimeInterval(60)
            add.addResource(with: .photo, data: imageData, options: nil)
            let video = PHAssetCreationRequest.forAsset()
            video.creationDate = dates.start.addingTimeInterval(120)
            video.addResource(with: .video, fileURL: movie, options: nil)
        }
        let media = Media()
        let catalog = try await media.discover(dates)
        XCTAssertEqual(catalog.items.count, 2)
        let photo = try XCTUnwrap(catalog.items.first)
        XCTAssertEqual(photo.asset.minute, 1)
        let request = Request(id: "photo", asset: photo.id, kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        let clean = try await media.evidence(request, from: photo, audio: false)
        let result = try checkJPEG(clean[0], max: 512)
        XCTAssertGreaterThan(result.height, result.width)
        let video = try XCTUnwrap(catalog.items.last)
        let frames = Request(id: "movie", asset: video.id, kind: .frames, timesMs: [0, 400, 900], startMs: 0, endMs: 0)
        let output = try await media.evidence(frames, from: video, audio: false)
        XCTAssertEqual(output.count, 3)
        try await media.favorite([photo])
        XCTAssertTrue(try photo.localAsset().isFavorite)
        XCTAssertFalse(try video.localAsset().isFavorite)
        try JSONEncoder().encode(photo).write(to: Fixture.root.appending(path: "revoke-test.json"),
                                               options: [.atomic, .completeFileProtection])
    }

    private func checkJPEGSource(_ data: Data) throws -> CGImage {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        return try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
    }
}

/// Invoked separately, after simctl revokes access granted to the preceding media test.
final class RevocationTests: XCTestCase {
    func testPreviousAssetIsInaccessibleAfterRevocation() async throws {
        guard Fixture.isProvisioned else { throw Failure.unsafe }
        let file = Fixture.root.appending(path: "revoke-test.json")
        let item = try JSONDecoder().decode(LocalItem.self, from: Data(contentsOf: file))
        try FileManager.default.removeItem(at: file)
        XCTAssertEqual(Access.photos(), .blocked)
        XCTAssertNotNil(item.localIdentifier)
        XCTAssertNil(item.fileURL)
        XCTAssertThrowsError(try item.localAsset())
        let request = Request(id: "blocked", asset: item.id, kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        do {
            _ = try await Media().evidence(request, from: item, audio: false)
            XCTFail("Previously allowed photo remained readable after revocation")
        } catch Failure.blocked {}
    }
}
#endif
