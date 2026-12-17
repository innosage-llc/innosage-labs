import AVFoundation

// Sensor hardware, file writing and control transitions share a serial owner.
// Audio uses a separate engine so stopping the camera never stops a live mic.
final class InterviewSensors: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  struct Snapshot {
    var session: AVCaptureSession?
    var recording = false
    var camera = false
    var mic = false
    var interrupted = false
    var seconds = 0
    var level: Float = 0
    var error: String?
    var retry = false
    var saving = false
    var epoch = 0
    var canStart: Bool { camera || mic }
  }
  enum Command { case preview, start(CGAffineTransform), camera, microphone, interrupt, stop, retry, cancel }
  private let queue = DispatchQueue(label: "co.innosage.interview.capture", qos: .userInitiated)
  private var state = Snapshot()
  private var output: AVCaptureVideoDataOutput?
  private var engine: AVAudioEngine?
  private var restoreSession: (() -> Void)?
  private var timer: DispatchSourceTimer?
  private var movie: InterviewMovie?
  private var pending: URL?
  private var silentTake: Bool?
  private var origin = 0.0
  private var pictureAfter = 0.0
  private var lastPicture = 0.0
  private var micAfter = 0.0
  private var lastSound = 0.0
  private var lastReport = 0.0
  private var lastBlack = 0.0
  private var closed = false
  private let allowAudio: Bool
  private let storage: InterviewStorage
  private let gate = NSLock()
  private var generation = 0
  var update: ((Snapshot) -> Void)?
  var completed: ((String) -> Void)?
  var progress: ((Int, Float) -> Void)?

  static var now: Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }
  init(storage: InterviewStorage, allowAudio: Bool) {
    self.storage = storage
    self.allowAudio = allowAudio
    state.mic = allowAudio
    super.init()
  }

  // Invalidate enqueued gestures synchronously on resignation. A new gesture
  // after the interrupt transition is required to open either sensor again.
  var epoch: Int { gate.withLock { generation } }

  func send(_ action: Command, epoch: Int) {
    if case .interrupt = action { gate.withLock { generation += 1 } }
    queue.async { [self] in
      guard !closed else { return }
      switch action {
      case .cancel:
        if movie == nil && !state.saving { close("cancelled") }
        return
      case .interrupt:
        if state.saving || state.retry { state.epoch = self.epoch; publish(); return }
        interrupt()
        return
      case .retry: commit(); return
      case .stop: finish(); return
      default: break
      }
      guard self.epoch == epoch, !state.saving, !state.retry else { return }
      state.error = nil
      do {
        switch action {
        case .preview:
          if let file = try storage.pendingFile() {
            pending = file
            silentTake = nil
            state.retry = true
          }
        case .start(let transform):
          guard state.canStart, movie == nil else { publish(); return }
          if state.mic { try startMic() }
          guard self.epoch == epoch else { return }
          let writer = try InterviewMovie(file: storage.newFile(), transform: transform,
                                          allowAudio: allowAudio, startedBlack: !state.camera)
          movie = writer
          origin = Self.now
          pictureAfter = origin
          lastPicture = origin
          lastSound = origin
          lastBlack = origin
          state.recording = true
          startTimer()
        case .camera:
          if state.camera { stopCamera() } else { try startCamera() }
          state.interrupted = false
        case .microphone:
          guard allowAudio else { publish(); return }
          if movie == nil { state.mic.toggle() }
          else if state.mic { stopMic() }
          else { try startMic() }
          state.interrupted = false
        default: break
        }
      } catch InterviewFailure.microphone {
        stopMic()
        state.error = "Microphone unavailable. Try again or record without sound."
      } catch InterviewFailure.camera {
        stopCamera()
        state.error = AVCaptureDevice.authorizationStatus(for: .video) == .authorized
          ? "Camera unavailable. Try again when the rear camera is free."
          : "Camera permission is off. Enable it in Settings to show video."
      } catch {
        stopMic()
        state.error = "Couldn’t start recording. Check available storage and try again."
      }
      if self.epoch == epoch { publish() }
    }
  }

  private func publish() {
    let snapshot = state
    DispatchQueue.main.async { [weak self] in
      guard let self, snapshot.epoch == self.epoch else { return }
      self.update?(snapshot)
    }
  }

  private func startCamera() throws {
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
      let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
      let input = try? AVCaptureDeviceInput(device: camera) else { throw InterviewFailure.camera }
    let session = AVCaptureSession()
    session.automaticallyConfiguresApplicationAudioSession = false
    let sink = AVCaptureVideoDataOutput()
    sink.alwaysDiscardsLateVideoFrames = true
    sink.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    guard session.canAddInput(input) else { throw InterviewFailure.camera }
    session.addInput(input)
    guard session.canSetSessionPreset(.hd1280x720), session.canAddOutput(sink) else { throw InterviewFailure.camera }
    session.sessionPreset = .hd1280x720
    session.addOutput(sink)
    sink.setSampleBufferDelegate(self, queue: queue)
    if let connection = sink.connection(with: .video), connection.isVideoOrientationSupported {
      connection.videoOrientation = .landscapeRight
    }
    guard state.epoch == epoch else { throw InterviewFailure.interrupted }
    pictureAfter = Self.now
    session.startRunning()
    guard session.isRunning && state.epoch == epoch else {
      sink.setSampleBufferDelegate(nil, queue: nil)
      session.stopRunning()
      throw InterviewFailure.camera
    }
    output = sink
    state.session = session
    state.camera = true
    lastPicture = Self.now
  }

  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
    guard output === self.output, state.camera, state.epoch == epoch, let frame = CMSampleBufferGetImageBuffer(sample) else { return }
    var pts = CMSampleBufferGetPresentationTimeStamp(sample)
    if let clock = state.session?.synchronizationClock {
      pts = CMSyncConvertTime(pts, from: clock, to: CMClockGetHostTimeClock())
    }
    guard pts.isNumeric, pts.seconds >= pictureAfter else { return }
    lastPicture = Self.now
    movie?.picture(frame, at: pts.seconds - origin)
  }

  private func stopCamera() {
    if state.camera, let movie {
      lastBlack = Self.now
      movie.blackout(at: lastBlack - origin)
    }
    output?.setSampleBufferDelegate(nil, queue: nil)
    output = nil
    state.session?.stopRunning()
    state.session = nil
    state.camera = false
  }

  private func startMic() throws {
    guard allowAudio, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
      throw InterviewFailure.microphone
    }
    let session = AVAudioSession.sharedInstance()
    let category = session.category, mode = session.mode, options = session.categoryOptions
    restoreSession = {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      try? session.setCategory(category, mode: mode, options: options)
    }
    do {
      try session.setCategory(.playAndRecord, mode: .videoRecording, options: [.defaultToSpeaker])
      try session.setActive(true)
      let engine = AVAudioEngine()
      let node = engine.inputNode
      let src = node.outputFormat(forBus: 0)
      guard src.channelCount > 0, src.sampleRate > 0,
            let dst = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48000, channels: 1, interleaved: true),
            let converter = AVAudioConverter(from: src, to: dst) else { throw InterviewFailure.microphone }
      converter.primeMethod = .none
      node.installTap(onBus: 0, bufferSize: 1024, format: src) { [weak self, weak engine] buffer, when in
        guard let self, let engine, when.isHostTimeValid else { return }
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * dst.sampleRate / src.sampleRate)) + 32
        guard let converted = AVAudioPCMBuffer(pcmFormat: dst, frameCapacity: capacity) else { return }
        var supplied = false
        let status = converter.convert(to: converted, error: nil) { _, answer in
          if supplied { answer.pointee = .noDataNow; return nil }
          supplied = true
          answer.pointee = .haveData
          return buffer
        }
        guard status != .error, converted.frameLength > 0, let data = converted.int16ChannelData else { return }
        let samples = Array(UnsafeBufferPointer(start: data[0], count: Int(converted.frameLength)))
        let timestamp = AVAudioTime.seconds(forHostTime: when.hostTime)
        self.queue.async { [weak self, weak engine] in
          guard let self, let engine, self.engine === engine, self.state.epoch == self.epoch,
                timestamp >= max(self.micAfter, self.origin), let movie = self.movie else { return }
          self.lastSound = Self.now
          movie.sound(samples, at: timestamp - self.origin)
          self.state.level = min(1, Float(samples.map { abs(Int($0)) }.max() ?? 0) / 9000)
        }
      }
      self.engine = engine
      micAfter = Self.now
      lastSound = micAfter
      guard state.epoch == epoch else { throw InterviewFailure.interrupted }
      try engine.start()
      state.mic = true
    } catch {
      stopMic()
      throw InterviewFailure.microphone
    }
  }

  private func stopMic() {
    engine?.inputNode.removeTap(onBus: 0)
    engine?.stop()
    engine = nil
    restoreSession?()
    restoreSession = nil
    state.level = 0
    state.mic = false
  }

  private func startTimer() {
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: .milliseconds(100))
    timer.setEventHandler { [weak self] in self?.tick() }
    self.timer = timer
    timer.resume()
  }

  private func tick() {
    guard let movie else { return }
    let now = Self.now
    let elapsed = max(0, now - origin)
    state.seconds = Int(elapsed)
    if movie.failed { finish(); return }
    if (state.camera && now - lastPicture > 2) || (state.mic && now - lastSound > 2) {
      gate.withLock { generation += 1 }
      interrupt()
      return
    }
    if !state.camera && now - lastBlack >= 0.2 {
      movie.blackout(at: elapsed)
      lastBlack = now
    }
    movie.silence(until: elapsed - (state.mic ? 0.4 : 0))
    if now - lastReport >= 0.09 {
      lastReport = now
      let seconds = state.seconds, level = state.level
      DispatchQueue.main.async { [weak self] in self?.progress?(seconds, level) }
    }
  }

  private func interrupt() {
    stopCamera()
    stopMic()
    state.interrupted = true
    state.epoch = epoch
    publish()
  }

  private func finish() {
    guard let movie else { return }
    let duration = Self.now - origin
    timer?.cancel()
    timer = nil
    self.movie = nil
    state.recording = false
    state.saving = true
    stopCamera()
    stopMic()
    publish()
    movie.finish(at: duration, on: queue) { [self] ok in
      guard ok else {
        try? FileManager.default.removeItem(at: movie.file)
        close("failed")
        return
      }
      pending = movie.file
      silentTake = !movie.receivedAudio
      commit()
    }
  }

  private func commit() {
    guard let pending else { return }
    do {
      if silentTake == nil {
        guard let recovered = try storage.pending(), recovered.file == pending else { throw InterviewFailure.storage }
        silentTake = recovered.silent
      }
      guard let silentTake else { throw InterviewFailure.storage }
      try storage.commit(pending, silent: silentTake)
      self.pending = nil
      close(silentTake ? "silent" : "saved")
    } catch {
      state.saving = false
      state.retry = true
      publish()
    }
  }

  private func close(_ result: String) {
    guard !closed else { return }
    closed = true
    stopCamera()
    stopMic()
    DispatchQueue.main.async { [weak self] in self?.completed?(result) }
  }

  deinit { timer?.cancel() }
}
