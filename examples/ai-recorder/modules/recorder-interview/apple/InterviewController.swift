import UIKit
import AVFoundation

private final class CaptureButton: UIControl {
  let disk = UIView()
  let symbol = UIImageView()
  let caption = UILabel()
  let detail = UILabel()
  let shutter: Bool

  init(shutter: Bool = false) {
    self.shutter = shutter
    super.init(frame: .zero)
    isAccessibilityElement = true
    accessibilityTraits = .button
    disk.isUserInteractionEnabled = false
    disk.backgroundColor = UIColor(white: 0.09, alpha: 0.88)
    disk.layer.borderColor = UIColor.white.withAlphaComponent(shutter ? 1 : 0.48).cgColor
    disk.layer.borderWidth = shutter ? 3.5 : 0.8
    addSubview(disk)
    symbol.tintColor = .white
    symbol.contentMode = .scaleAspectFit
    disk.addSubview(symbol)
    for label in [caption, detail] {
      label.textColor = .white
      label.textAlignment = .center
      label.adjustsFontForContentSizeCategory = true
      label.adjustsFontSizeToFitWidth = true
      label.minimumScaleFactor = 0.7
      label.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for:
        .systemFont(ofSize: label === caption ? 14 : 12, weight: label === caption ? .semibold : .regular),
        maximumPointSize: 20)
      addSubview(label)
    }
    detail.textColor = .lightGray
  }

  required init?(coder: NSCoder) { fatalError("Programmatic view") }

  func configure(_ title: String, _ icon: String, _ value: String = "", enabled: Bool = true) {
    caption.text = title
    detail.text = value
    accessibilityLabel = title
    accessibilityValue = value
    isEnabled = enabled
    accessibilityTraits = enabled ? .button : [.button, .notEnabled]
    alpha = enabled ? 1 : 0.67
    symbol.image = UIImage(systemName: icon)
    if shutter { symbol.tintColor = icon == "circle.fill" ? .systemRed : .white }
    setNeedsLayout()
  }

  override var isHighlighted: Bool {
    didSet { disk.transform = isHighlighted ? CGAffineTransform(scaleX: 0.91, y: 0.91) : .identity }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let small = bounds.height < 110
    let diameter: CGFloat = shutter ? (small ? 64 : 76) : (small ? 48 : 56)
    disk.bounds = CGRect(x: 0, y: 0, width: diameter, height: diameter)
    disk.center = CGPoint(x: bounds.midX, y: small ? 32 : 41)
    disk.layer.cornerRadius = diameter / 2
    let inset: CGFloat = shutter ? (symbol.tintColor == .white ? 18 : 5) : 14
    symbol.frame = disk.bounds.insetBy(dx: inset, dy: inset)
    caption.frame = CGRect(x: 1, y: small ? 66 : 84, width: bounds.width - 2, height: 21)
    detail.frame = CGRect(x: 0, y: 105, width: bounds.width, height: 18)
    detail.isHidden = small
  }
}

final class InterviewController: UIViewController {
  private let sensors: InterviewSensors
  private let allowAudio: Bool
  private let continuing: Bool
  private var done: ((String) -> Void)?
  private let picture = UIView()
  private var preview: AVCaptureVideoPreviewLayer?
  private let shade = CAGradientLayer()
  private let close = UIButton(type: .system)
  private let status = UILabel()
  private let camera = CaptureButton()
  private let record = CaptureButton(shutter: true)
  private let mic = CaptureButton()
  private let message = UIStackView()
  private let heading = UILabel(), explanation = UILabel(), hint = UILabel()
  private let icon = UIImageView()
  private let meter = UIProgressView(progressViewStyle: .default)
  private let retry = UIButton(type: .system)
  private let spinner = UIActivityIndicatorView(style: .large)
  private let notice = UILabel()
  private var state = InterviewSensors.Snapshot()
  private var waiting = true
  private var started = false
  private var cameraPermissionEpoch: Int?
  private var frozenOrientation: UIInterfaceOrientation?

  init(storage: InterviewStorage, allowAudio: Bool, done: @escaping (String) -> Void) {
    self.allowAudio = allowAudio
    continuing = storage.continuationID != nil
    self.done = done
    sensors = InterviewSensors(storage: storage, allowAudio: allowAudio)
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .fullScreen
    isModalInPresentation = true
  }

  required init?(coder: NSCoder) { fatalError("Programmatic view") }
  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
  override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
    switch frozenOrientation {
    case .portrait: return .portrait
    case .landscapeLeft: return .landscapeLeft
    case .landscapeRight: return .landscapeRight
    default: return .allButUpsideDown
    }
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    picture.backgroundColor = .black
    picture.isUserInteractionEnabled = false
    view.addSubview(picture)
    shade.colors = [UIColor.black.withAlphaComponent(0.7).cgColor, UIColor.clear.cgColor,
                    UIColor.clear.cgColor, UIColor.black.withAlphaComponent(0.95).cgColor]
    view.layer.addSublayer(shade)
    for control in [camera, record, mic, close, status, message, notice, retry, spinner] as [UIView] {
      view.addSubview(control)
    }
    close.setImage(UIImage(systemName: "xmark"), for: .normal)
    close.tintColor = .white
    close.backgroundColor = UIColor(white: 0.1, alpha: 0.8)
    close.layer.cornerRadius = 23
    close.accessibilityLabel = "Close camera"
    close.addTarget(self, action: #selector(leave), for: .touchUpInside)
    status.font = .monospacedDigitSystemFont(ofSize: 16, weight: .semibold)
    status.backgroundColor = UIColor(white: 0.09, alpha: 0.9)
    status.layer.cornerRadius = 19
    status.clipsToBounds = true
    message.axis = .vertical
    message.alignment = .center
    message.spacing = 10
    icon.tintColor = .white
    icon.contentMode = .scaleAspectFit
    icon.heightAnchor.constraint(equalToConstant: 39).isActive = true
    icon.widthAnchor.constraint(equalToConstant: 46).isActive = true
    for item in [icon, heading, explanation, hint, meter] as [UIView] { message.addArrangedSubview(item) }
    heading.font = .systemFont(ofSize: 27, weight: .bold)
    explanation.font = .systemFont(ofSize: 17, weight: .medium)
    hint.font = .systemFont(ofSize: 15)
    notice.font = .systemFont(ofSize: 14, weight: .medium)
    for label in [heading, explanation, hint, status, notice] {
      label.textColor = label === hint ? .lightGray : .white
      label.textAlignment = .center
      label.numberOfLines = label === status ? 1 : 3
      label.adjustsFontSizeToFitWidth = true
      label.minimumScaleFactor = 0.76
    }
    meter.widthAnchor.constraint(equalToConstant: 88).isActive = true
    meter.progressTintColor = .systemRed
    meter.trackTintColor = .darkGray
    notice.backgroundColor = UIColor.black.withAlphaComponent(0.86)
    notice.layer.cornerRadius = 12
    notice.clipsToBounds = true
    spinner.color = .white
    var config = UIButton.Configuration.filled()
    config.title = "Retry save"
    config.baseForegroundColor = .black
    config.baseBackgroundColor = .white
    config.cornerStyle = .capsule
    retry.configuration = config
    retry.addTarget(self, action: #selector(retrySave), for: .touchUpInside)
    camera.addTarget(self, action: #selector(toggleCamera), for: .touchUpInside)
    mic.addTarget(self, action: #selector(toggleMic), for: .touchUpInside)
    record.addTarget(self, action: #selector(shutter), for: .touchUpInside)
    camera.accessibilityIdentifier = "interview-camera"
    mic.accessibilityIdentifier = "interview-mic"
    record.accessibilityIdentifier = "interview-shutter"
    sensors.update = { [weak self] in self?.apply($0) }
    sensors.progress = { [weak self] seconds, level in
      guard let self, self.state.recording else { return }
      self.showTime(seconds)
      self.meter.progress = level
    }
    sensors.completed = { [weak self] result in self?.finish(result) }
    let nc = NotificationCenter.default
    nc.addObserver(self, selector: #selector(resigning), name: UIApplication.willResignActiveNotification, object: nil)
    nc.addObserver(self, selector: #selector(backgrounded), name: UIApplication.didEnterBackgroundNotification, object: nil)
    nc.addObserver(self, selector: #selector(activate), name: UIApplication.didBecomeActiveNotification, object: nil)
    nc.addObserver(self, selector: #selector(sceneChanged(_:)), name: UIScene.willDeactivateNotification, object: nil)
    nc.addObserver(self, selector: #selector(sceneChanged(_:)), name: UIScene.didEnterBackgroundNotification, object: nil)
    nc.addObserver(self, selector: #selector(sceneChanged(_:)), name: UIScene.didActivateNotification, object: nil)
    nc.addObserver(self, selector: #selector(hardwareChanged(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    nc.addObserver(self, selector: #selector(hardwareChanged(_:)), name: AVAudioSession.mediaServicesWereLostNotification, object: nil)
    nc.addObserver(self, selector: #selector(hardwareChanged(_:)), name: .AVCaptureSessionWasInterrupted, object: nil)
    nc.addObserver(self, selector: #selector(hardwareChanged(_:)), name: .AVCaptureSessionRuntimeError, object: nil)
    render()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    activate()
  }

  private var recordingViewIsActive: Bool {
    guard let window = viewIfLoaded?.window, UIApplication.shared.applicationState == .active else { return false }
    return window.windowScene.map { $0.activationState == .foregroundActive } ?? true
  }

  @objc private func sceneChanged(_ event: Notification) {
    guard let scene = event.object as? UIScene, scene === viewIfLoaded?.window?.windowScene else { return }
    if event.name == UIScene.didActivateNotification { activate() }
    else if event.name == UIScene.willDeactivateNotification { resigning() }
    else { backgrounded() }
  }

  @objc private func activate() {
    guard !started, recordingViewIsActive else { return }
    started = true
    sensors.send(.preview, epoch: sensors.epoch)
  }

  @objc private func hardwareChanged(_ notification: Notification) {
    if notification.name == AVAudioSession.interruptionNotification {
      guard notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt ==
        AVAudioSession.InterruptionType.began.rawValue else { return }
      sensors.send(.audioInterrupted, epoch: sensors.epoch)
      return
    }
    if notification.name == AVAudioSession.mediaServicesWereLostNotification {
      sensors.send(.audioInterrupted, epoch: sensors.epoch)
      return
    }
    guard let session = notification.object as? AVCaptureSession else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self, self.state.session === session else { return }
      self.hidePicture()
      self.sensors.send(.cameraInterrupted(session), epoch: self.sensors.epoch)
    }
  }

  // A camera permission sheet may resign the app when no camera is open. A
  // real background transition always closes camera; audio is independent.
  @objc private func resigning() {
    if cameraPermissionEpoch == nil { inactive() }
  }

  @objc private func backgrounded() { inactive() }

  private func inactive() {
    cameraPermissionEpoch = nil
    guard started, done != nil, !state.retry, !state.saving else { return }
    for control in [camera, record, mic] { control.cancelTracking(with: nil) }
    hidePicture()
    waiting = true
    sensors.send(.inactive, epoch: sensors.epoch)
    render()
  }

  private func hidePicture() {
    picture.isHidden = true
    preview?.removeFromSuperlayer()
    preview = nil
  }

  private func apply(_ next: InterviewSensors.Snapshot) {
    guard done != nil else { return }
    state = next
    waiting = false
    if !next.recording { frozenOrientation = nil; setNeedsUpdateOfSupportedInterfaceOrientations() }
    if !recordingViewIsActive {
      hidePicture()
    } else if let session = next.session, preview?.session !== session {
      hidePicture()
      let layer = AVCaptureVideoPreviewLayer(session: session)
      layer.videoGravity = .resizeAspect
      picture.layer.addSublayer(layer)
      preview = layer
      picture.isHidden = false
    } else if next.session == nil { hidePicture() }
    render()
    if message.isHidden == false {
      UIAccessibility.post(notification: .announcement, argument: [heading.text, explanation.text].compactMap { $0 }.joined(separator: ". "))
    }
  }

  private var orientation: UIInterfaceOrientation {
    frozenOrientation ?? view.window?.windowScene?.interfaceOrientation ?? .portrait
  }

  private func command(_ action: InterviewSensors.Command) {
    guard !waiting, state.epoch == sensors.epoch, recordingViewIsActive else { return }
    waiting = true
    render()
    sensors.send(action, epoch: state.epoch)
  }

  @objc private func toggleCamera() {
    guard !waiting, recordingViewIsActive else { return }
    if !state.camera, AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
      let epoch = state.epoch
      cameraPermissionEpoch = epoch
      waiting = true
      render()
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        DispatchQueue.main.async {
          guard let self, self.cameraPermissionEpoch == epoch, self.sensors.epoch == epoch else { return }
          self.cameraPermissionEpoch = nil
          self.waiting = false
          // A stale gesture must not open the camera when a sheet disappears.
          self.state.error = granted
            ? "Permission granted. Tap the camera button again when ready."
            : "Camera permission is off. Enable it in Settings to show video."
          self.render()
        }
      }
      return
    }
    if state.camera { hidePicture() }
    command(.camera)
  }
  @objc private func toggleMic() { command(.microphone) }
  @objc private func retrySave() { command(.retry) }

  @objc private func shutter() {
    guard !waiting, recordingViewIsActive else { return }
    if state.recording { hidePicture(); command(.stop); return }
    guard allowAudio else {
      let alert = UIAlertController(title: "Record without audio?", message: "Microphone access is off. This video will be silent.", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
      alert.addAction(UIAlertAction(title: "Record without audio", style: .default) { [weak self] _ in self?.beginTake() })
      present(alert, animated: true)
      return
    }
    beginTake()
  }

  private func beginTake() {
    guard state.canStart, !state.recording, !waiting, state.epoch == sensors.epoch else { return }
    frozenOrientation = orientation
    setNeedsUpdateOfSupportedInterfaceOrientations()
    let angle: CGFloat
    switch orientation {
    case .landscapeLeft: angle = .pi
    case .landscapeRight: angle = 0
    default: angle = .pi / 2
    }
    command(.start(CGAffineTransform(rotationAngle: angle)))
  }

  @objc private func leave() {
    guard !waiting else { return }
    if !state.recording { command(.cancel); return }
    let choice = UIAlertController(title: "End this recording?", message: "Save one video on this iPhone.", preferredStyle: .actionSheet)
    choice.addAction(UIAlertAction(title: "Stop & save", style: .default) { [weak self] _ in self?.shutter() })
    if continuing {
      choice.addAction(UIAlertAction(title: "Discard this attempt", style: .destructive) { [weak self] _ in self?.command(.discard) })
    }
    choice.addAction(UIAlertAction(title: "Keep recording", style: .cancel))
    choice.popoverPresentationController?.sourceView = close
    present(choice, animated: true)
  }

  private func showTime(_ seconds: Int) {
    let text = String(format: "●  REC   %02d:%02d", seconds / 60, seconds % 60)
    let display = NSMutableAttributedString(string: text)
    display.addAttribute(.foregroundColor, value: UIColor.systemRed, range: NSRange(location: 0, length: 1))
    status.attributedText = display
    status.accessibilityLabel = "Recording, \(seconds / 60) minutes \(seconds % 60) seconds"
  }

  private func render() {
    let ending = state.saving || state.retry
    let closing = waiting && state.camera && picture.isHidden
    let paused = !state.camera || closing
    let off = state.interrupted && !state.camera && !state.mic
    close.isHidden = state.saving
    close.isEnabled = !waiting
    close.accessibilityLabel = state.retry ? "Close and retry later" : "Close camera"
    status.isHidden = ending
    if state.recording { showTime(state.seconds) }
    else { status.attributedText = nil; status.text = "Preview"; status.accessibilityLabel = "Preview" }
    record.isHidden = ending
    record.configure(state.recording ? "Stop & save" : "Record", state.recording ? "stop.fill" : "circle.fill",
                     enabled: !waiting && (state.recording || state.canStart))
    camera.isHidden = ending
    let cameraAction = state.recording ? "Resume camera" : "Open camera"
    let pauseAction = state.recording ? "Pause camera" : "Turn camera off"
    camera.configure(closing ? "Closing…" : paused ? cameraAction : pauseAction,
                     paused ? "video" : "video.slash", closing ? "Preview black" : paused ? "Camera off" : "Camera on",
                     enabled: !waiting)
    mic.isHidden = ending
    mic.configure(!allowAudio ? "Mic off" : state.mic ? "Mute mic" : "Unmute mic",
                  state.mic ? "mic" : "mic.slash",
                  !allowAudio ? "No access" : state.mic ? (state.recording ? "Mic on" : "Mic ready") : "Mic off",
                  enabled: !waiting && allowAudio)
    message.isHidden = !paused && !ending
    icon.image = UIImage(systemName: state.retry ? "arrow.clockwise" : "video.slash")
    retry.isHidden = !state.retry
    retry.isEnabled = !waiting
    let busy = state.saving || (waiting && !state.camera && !state.recording && !state.retry)
    busy ? spinner.startAnimating() : spinner.stopAnimating()
    icon.isHidden = busy
    meter.isHidden = !state.mic || !state.recording || !paused || closing
    notice.text = state.error
    notice.isHidden = state.error == nil || paused
    if state.retry {
      heading.text = "Couldn’t save video"
      explanation.text = "Your take is still on this iPhone."
      hint.text = "Free up space and retry, or close and try again from Add camera."
    } else if state.saving {
      heading.text = "Saving video…"
      explanation.text = "Camera and mic are off."
      hint.text = nil
    } else if closing {
      heading.text = "Closing camera…"
      explanation.text = "Wait for “Camera paused” before showing anything private."
      hint.text = nil
    } else if off {
      heading.text = state.recording ? "Recording interrupted" : "Preview interrupted"
      explanation.text = state.error ?? "Camera and mic are off."
      hint.text = "Resume each one when you’re ready."
    } else if paused {
      heading.text = busy ? "Preparing…" : (state.recording ? "Camera paused" : "Camera off")
      explanation.text = busy ? nil : state.error ?? (state.mic && state.recording ? "Your mic is still recording." :
        !allowAudio ? "Microphone access is off." : state.recording ? "Mic is muted." :
        state.mic ? "Record with sound and a black picture, or turn on the camera." : "Turn on the camera or mic to record.")
      hint.text = !state.recording ? (state.mic ? "An active mic keeps recording when you lock or switch apps." : nil)
        : state.mic ? "This part of the video will be black." : "This part will be black and silent."
    }
    for label in [heading, explanation, hint] { label.isHidden = label.text?.isEmpty ?? true }
    view.setNeedsLayout()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let box = view.bounds, safe = view.safeAreaLayoutGuide.layoutFrame
    let wide = box.width > box.height
    picture.frame = box
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    preview?.frame = picture.bounds
    if let connection = preview?.connection, connection.isVideoOrientationSupported {
      switch orientation {
      case .landscapeLeft: connection.videoOrientation = .landscapeLeft
      case .landscapeRight: connection.videoOrientation = .landscapeRight
      default: connection.videoOrientation = .portrait
      }
    }
    shade.frame = box
    shade.startPoint = wide ? CGPoint(x: 0, y: 0.5) : CGPoint(x: 0.5, y: 0)
    shade.endPoint = wide ? CGPoint(x: 1, y: 0.5) : CGPoint(x: 0.5, y: 1)
    shade.locations = [0, 0.23, 0.65, 1]
    CATransaction.commit()
    let cx = box.midX
    close.frame = CGRect(x: safe.minX + 16, y: safe.minY + 6, width: 46, height: 46)
    status.frame = CGRect(x: cx - 78, y: safe.minY + 10, width: 156, height: 38)
    let controls = [camera, record, mic]
    for (i, control) in controls.enumerated() {
      if wide {
        let h = min(100, safe.height / 3)
        control.frame = CGRect(x: safe.maxX - 135, y: safe.midY + CGFloat(i - 1) * safe.height / 3 - h/2,
                               width: 134, height: h)
      } else {
        let width = safe.width / 3
        control.frame = CGRect(x: safe.minX + CGFloat(i) * width, y: safe.maxY - 139, width: width, height: 126)
      }
    }
    let ending = state.retry || state.saving
    let available = wide && !ending ? safe.inset(by: UIEdgeInsets(top: 58, left: 24, bottom: 6, right: 142)) :
      safe.inset(by: UIEdgeInsets(top: ending ? 16 : 66, left: 15, bottom: ending ? 16 : 150, right: 15))
    // A stack view has no intrinsic height. Measure its arranged content at
    // the actual available width so the privacy status remains visible.
    for label in [heading, explanation, hint] { label.preferredMaxLayoutWidth = available.width }
    let measured = message.systemLayoutSizeFitting(
      CGSize(width: available.width, height: UIView.layoutFittingCompressedSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
    let h = min(available.height, ceil(measured.height))
    message.frame = CGRect(x: available.minX, y: available.midY - h / 2 + (state.retry ? -34 : 0),
                           width: available.width, height: h)
    spinner.center = CGPoint(x: message.frame.midX, y: message.frame.minY - 34)
    retry.frame = CGRect(x: cx - 126, y: message.frame.maxY + 22, width: 252, height: 53)
    notice.frame = CGRect(x: available.minX, y: available.minY, width: available.width, height: 65)
  }

  private func finish(_ result: String) {
    guard let done else { return }
    self.done = nil
    hidePicture()
    NotificationCenter.default.removeObserver(self)
    dismiss(animated: true) { done(result) }
  }
}
