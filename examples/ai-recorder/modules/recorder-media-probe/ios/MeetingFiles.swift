import AVFoundation
import UIKit

enum MeetingFiles {
  static func frame(_ uri: String, _ ms: Int) throws -> String {
    let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
      appropriateFor: nil, create: false).appendingPathComponent("RecorderInterviews/Saved")
    guard let url = URL(string: uri), url.isFileURL, ms >= 0, url.pathExtension == "mp4",
          url.resolvingSymlinksInPath().deletingLastPathComponent().path == base.resolvingSymlinksInPath().path
    else { throw CocoaError(.fileReadNoPermission) }
    let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 1920, height: 1920)
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
    let image = try generator.copyCGImage(at: CMTime(value: Int64(ms), timescale: 1000), actualTime: nil)
    guard let data = UIImage(cgImage: image).jpegData(compressionQuality: 0.9) else { throw CocoaError(.fileReadCorruptFile) }
    return data.base64EncodedString()
  }

  @MainActor static func present(_ uris: [String], save: Bool, from presenter: UIViewController?) throws {
    let root = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask,
      appropriateFor: nil, create: false).appendingPathComponent("meeting-shares").resolvingSymlinksInPath()
    let files = try uris.map { uri -> URL in
      guard let url = URL(string: uri), url.isFileURL,
            url.resolvingSymlinksInPath().deletingLastPathComponent().deletingLastPathComponent().path == root.path,
            try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
      else { throw CocoaError(.fileReadNoPermission) }
      return url
    }
    guard !files.isEmpty, let presenter, let view = presenter.viewIfLoaded, view.window != nil,
          presenter.presentedViewController == nil, !presenter.isBeingDismissed
    else { throw CocoaError(.userCancelled) }
    let controller: UIViewController
    if save {
      controller = UIDocumentPickerViewController(forExporting: files, asCopy: true)
    } else {
      let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
      if Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription") == nil {
        sheet.excludedActivityTypes = [.saveToCameraRoll]
      }
      controller = sheet
    }
    controller.popoverPresentationController?.sourceView = view
    controller.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
    presenter.present(controller, animated: true)
  }
}
