import AVFoundation
import ExpoModulesCore

private struct UploadError: LocalizedError {
  var errorDescription: String? { "The local recording or upload request is unavailable." }
}

private final class DirectUpload: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  private let lock = NSLock()
  private var tasks: [String: URLSessionUploadTask] = [:]
  private var cancelled = Set<String>()
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.timeoutIntervalForResource = 1800
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }

  func send(_ id: String, _ req: URLRequest, _ file: URL, _ promise: Promise) {
    lock.lock(); defer { lock.unlock() }
    guard !cancelled.contains(id) else { promise.reject(UploadError()); return }
    let task = session.uploadTask(with: req, fromFile: file) { _, response, error in
      if let code = (response as? HTTPURLResponse)?.statusCode, error == nil { promise.resolve(code) }
      else { promise.reject(UploadError()) }
    }
    tasks[id] = task
    task.resume()
  }
  func cancel(_ id: String) {
    lock.lock(); defer { lock.unlock() }
    cancelled.insert(id); tasks[id]?.cancel()
  }
  func release(_ id: String) {
    lock.lock(); defer { lock.unlock() }
    cancelled.remove(id); tasks.removeValue(forKey: id)
  }
  func close() {
    lock.lock(); defer { lock.unlock() }
    session.invalidateAndCancel()
  }
}

public final class RecorderUploadModule: Module {
  private let uploads = DirectUpload()
  private func recording(_ uri: String, in directory: String = "recordings") throws -> URL {
    guard let url = URL(string: uri), url.isFileURL, (url.host ?? "").isEmpty, url.query == nil, url.fragment == nil else { throw UploadError() }
    let file = url.resolvingSymlinksInPath().standardizedFileURL
    let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent(directory)
    let parent = file.deletingLastPathComponent().path
    let derivatives = folder.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent("recorder-interview-audio")
    let stem = file.deletingPathExtension().lastPathComponent
    let cameraAudio = Bundle.main.object(forInfoDictionaryKey: "RecorderInternalTestFlight") as? Bool == true &&
      directory == "recordings" && UUID(uuidString: stem)?.uuidString == stem &&
      parent == derivatives.standardizedFileURL.path &&
      url.lastPathComponent == file.lastPathComponent &&
      url.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path == parent
    guard file.pathExtension == "m4a",
          cameraAudio || parent == folder.resolvingSymlinksInPath().standardizedFileURL.path else { throw UploadError() }
    return file
  }
  public func definition() -> ModuleDefinition {
    Name("RecorderUpload")
    Function("privateProConfiguration") { () throws -> [String: Any] in
      let info = Bundle.main.infoDictionary ?? [:]
      if info["RecorderPrivateProOrigin"] == nil && info["RecorderPrivateProEpoch"] == nil { return [:] }
      guard info["RecorderInternalTestFlight"] as? Bool == true,
            let origin = info["RecorderPrivateProOrigin"] as? String,
            let epoch = info["RecorderPrivateProEpoch"] as? Int else { throw UploadError() }
      return ["origin": origin, "epoch": epoch]
    }
    AsyncFunction("recordingDurationMillis") { (uri: String) async throws -> Double? in
      let seconds = try await AVURLAsset(url: self.recording(uri)).load(.duration).seconds
      return seconds.isFinite && seconds > 0 ? seconds * 1000 : nil
    }
    AsyncFunction("pendingRecordingDurationMillis") { (uri: String) async throws -> Double? in
      let file = try self.recording(uri, in: "ExpoAudio")
      let namePattern = #"^Recording-[0-9]{13}-[a-fA-F0-9-]{36}\.m4a$"#
      guard file.lastPathComponent.range(of: namePattern, options: .regularExpression) != nil else { throw UploadError() }
      let seconds = try await AVURLAsset(url: file).load(.duration).seconds
      return seconds.isFinite && seconds > 0 ? seconds * 1000 : nil
    }
    AsyncFunction("upload") { (id: String, address: String, uri: String, token: String, hash: String, size: Double, promise: Promise) in
      let file = try self.recording(uri)
      guard let url = URL(string: address), url.scheme == "https", url.user == nil, url.password == nil,
            url.query == nil, url.fragment == nil,
            url.path.range(of: #"^/v1/sessions/tx_[A-Za-z0-9_-]+/upload$"#, options: .regularExpression) != nil,
            token.range(of: #"^[A-Za-z0-9_-]{16,4096}$"#, options: .regularExpression) != nil,
            hash.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil,
            let bytes = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
            bytes > 0, bytes <= 536870912, size == Double(bytes) else { throw UploadError() }
      var req = URLRequest(url: url)
      req.httpMethod = "POST"
      req.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
      req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
      req.setValue(hash, forHTTPHeaderField: "X-Content-SHA256")
      self.uploads.send(id, req, file, promise)
    }
    Function("cancel") { (id: String) in self.uploads.cancel(id) }
    Function("release") { (id: String) in self.uploads.release(id) }
    OnDestroy { self.uploads.close() }
  }
}
