import ExpoModulesCore

#if RECORDER_INTERNAL_CAMERA
import AVFoundation
import AVKit
import UIKit

public final class RecorderInterviewModule: Module {
  private var presenting = false
  private let exportLock = NSLock()
  private var conversion: (String, SmallerVideoJob)?

  private static var enabled: Bool {
    let info = Bundle.main.infoDictionary
    return info?["RecorderInternalTestFlight"] as? Bool == true &&
      info?["NSCameraUsageDescription"] as? String != nil &&
      info?["NSMicrophoneUsageDescription"] as? String != nil
  }

  private static func blocked(_ type: AVMediaType) -> Bool {
    switch AVCaptureDevice.authorizationStatus(for: type) {
    case .denied, .restricted: return true
    default: return false
    }
  }

  private static func savedVideo(_ id: String) async -> SavedInterview? {
    guard enabled, let storage = try? InterviewStorage() else { return nil }
    return await storage.savedVideo(id)
  }

  @MainActor
  private func present(_ video: SavedInterview, sharing: Bool) -> Bool {
    guard !presenting, UIApplication.shared.applicationState == .active,
          let presenter = appContext?.utilities?.currentViewController(),
          let view = presenter.viewIfLoaded, view.window != nil,
          presenter.presentedViewController == nil, !presenter.isBeingDismissed,
          !(presenter is AVPlayerViewController), !(presenter is UIActivityViewController)
    else { return false }
    if sharing {
      let sheet = UIActivityViewController(activityItems: [video.url], applicationActivities: nil)
      if Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription") == nil {
        sheet.excludedActivityTypes = [.saveToCameraRoll]
      }
      sheet.popoverPresentationController?.sourceView = view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY,
                                                              width: 1, height: 1)
      presenter.present(sheet, animated: true)
    } else {
      let player = AVPlayer(playerItem: AVPlayerItem(asset: SavedInterview.asset(video.url)))
      player.allowsExternalPlayback = false
      player.audiovisualBackgroundPlaybackPolicy = .pauses
      let screen = AVPlayerViewController()
      screen.player = player
      screen.allowsPictureInPicturePlayback = false
      screen.modalPresentationStyle = .fullScreen
      presenter.present(screen, animated: true) {
        if UIApplication.shared.applicationState == .active { player.play() }
      }
    }
    return true
  }

  public func definition() -> ModuleDefinition {
    Name("RecorderInterview")

    Function("access") { () -> [String: Bool]? in
      guard Self.enabled else { return nil }
      return ["cameraBlocked": Self.blocked(.video), "micBlocked": Self.blocked(.audio)]
    }

    // Saved recordings remain available if capture permissions are later revoked.
    AsyncFunction("importVideo") { (cacheName: String, label: String) async throws -> [String: Any]? in
      guard Self.enabled else { return nil }
      return try await InterviewStorage().importVideo(cacheName, label: label)?.entry
    }
    AsyncFunction("listVideos") { () async throws -> [[String: Any]] in
      guard Self.enabled else { return [] }
      let videos = try await InterviewStorage().savedVideos()
      return videos.map { $0.entry }
    }

    Function("smallerVideoProgress") { (id: String) -> Int in
      self.exportLock.withLock { self.conversion?.0 == id ? self.conversion?.1.progress ?? 0 : 0 }
    }
    Function("cancelSmallerVideo") { (id: String) in
      self.exportLock.withLock { if self.conversion?.0 == id { self.conversion?.1.cancel() } }
    }
    AsyncFunction("createSmallerVideo") { (id: String, bitsPerPixel: Double) async -> [String: Any] in
      let job = SmallerVideoJob()
      guard Self.enabled, self.exportLock.withLock({
        if self.conversion != nil { return false }
        self.conversion = (id, job)
        return true
      }) else { return ["error": "unavailable"] }
      defer { self.exportLock.withLock { self.conversion = nil } }
      do {
        let copy = try await InterviewStorage().smallerCopy(id, bitsPerPixel: bitsPerPixel, job: job)
        return copy.entry
      } catch SmallerVideoFailure.cancelled { return ["error": "cancelled"] }
      catch SmallerVideoFailure.notSmaller { return ["error": "notSmaller"] }
      catch { return ["error": "failed"] }
    }

    // A finished, unpublished take needs disk access only. Neither query nor
    // explicit recovery opens the capture controller or requests permissions.
    AsyncFunction("pendingVideo") { () throws -> String? in
      guard Self.enabled else { return nil }
      return try InterviewStorage().pendingFile()?.lastPathComponent
    }

    AsyncFunction("retrySaveVideo") { (id: String) throws -> Bool in
      guard Self.enabled else { return false }
      let storage = try InterviewStorage()
      guard let recovered = try storage.pending(), recovered.file.lastPathComponent == id else { return false }
      try storage.commit(recovered.file, silent: recovered.silent)
      return true
    }

    AsyncFunction("videoPoster") { (id: String) async -> String? in
      await Self.savedVideo(id)?.poster()
    }

    AsyncFunction("savedVideoUri") { (id: String) async -> String? in
      guard Self.enabled else { return nil }
      return try? await InterviewStorage().savedVideoUri(id)
    }

    AsyncFunction("prepareAudio") { (id: String) async -> [String: String] in
      guard Self.enabled else { return ["error": "unavailable"] }
      do {
        guard let uri = try await InterviewStorage().prepareAudio(id) else { return ["error": "unavailable"] }
        return ["uri": uri]
      } catch InterviewAudioFailure.timeline {
        return ["error": "timeline"]
      } catch InterviewAudioFailure.tooLarge {
        return ["error": "tooLarge"]
      } catch InterviewAudioFailure.tooLong {
        return ["error": "tooLong"]
      } catch {
        return ["error": "export"]
      }
    }

    AsyncFunction("removeVideo") { (id: String) throws -> Bool in
      guard Self.enabled else { return false }
      return try InterviewStorage().removeVideo(id)
    }

    AsyncFunction("playVideo") { (id: String) async -> Bool in
      guard let video = await Self.savedVideo(id) else { return false }
      return await self.present(video, sharing: false)
    }

    AsyncFunction("shareVideo") { (id: String) async -> Bool in
      guard let video = await Self.savedVideo(id) else { return false }
      return await self.present(video, sharing: true)
    }

    AsyncFunction("request") { (camera: Bool, promise: Promise) in
      guard Self.enabled, UIApplication.shared.applicationState == .active else {
        promise.resolve(false)
        return
      }
      let type: AVMediaType = camera ? .video : .audio
      if AVCaptureDevice.authorizationStatus(for: type) == .notDetermined {
        AVCaptureDevice.requestAccess(for: type) { promise.resolve($0) }
      } else {
        promise.resolve(AVCaptureDevice.authorizationStatus(for: type) == .authorized)
      }
    }.runOnQueue(.main)

    AsyncFunction("open") { (audio: Bool, continuation: String?, promise: Promise) in
      MainActor.assumeIsolated {
        guard Self.enabled, !self.presenting, UIApplication.shared.applicationState == .active,
              !audio || AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
              let presenter = self.appContext?.utilities?.currentViewController(),
              presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil,
              !presenter.isBeingDismissed else {
          promise.resolve("unavailable")
          return
        }
        guard var storage = try? InterviewStorage() else {
          promise.resolve("storage")
          return
        }
        if let continuation {
          guard let id = UUID(uuidString: continuation), (try? storage.pendingFile()) == nil,
                !FileManager.default.fileExists(atPath: storage.root.appendingPathComponent("Saved/" + id.uuidString + ".mp4").path) else {
            promise.resolve("storage")
            return
          }
          storage.continuationID = id
        }
        self.presenting = true
        let camera = InterviewController(storage: storage, allowAudio: audio) { result in
          self.presenting = false
          promise.resolve(result)
        }
        presenter.present(camera, animated: true)
      }
    }.runOnQueue(.main)
  }
}

#else
// Autolinking needs the same module name. Ordinary builds omit the AV capture implementation.
public final class RecorderInterviewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RecorderInterview")
    Function("access") { () -> [String: Bool]? in nil }
  }
}
#endif
