import Foundation

// Activity changes must retire a pending gesture/camera frame, but must not
// revoke already-authorized mic callbacks. An actual audio loss revokes both.
final class InterviewCaptureGate {
  private let lock = NSLock()
  private var gesture = 0
  private var microphone = 0

  var epoch: Int { lock.withLock { gesture } }
  var microphoneEpoch: Int { lock.withLock { microphone } }

  func invalidate(audio: Bool = false) {
    lock.withLock {
      gesture += 1
      if audio { microphone += 1 }
    }
  }

  static func keepsAudio(recording: Bool, engine: Bool, authorized: Bool) -> Bool {
    recording && engine && authorized
  }
}

// Map hardware sample timestamps into a clock that includes suspended time.
// A deliberately muted take's blackout/silence still has a real duration.
enum InterviewCaptureClock {
  private static let base = ContinuousClock.now

  static var now: Double {
    let value = base.duration(to: .now).components
    return Double(value.seconds) + Double(value.attoseconds) / 1e18
  }

  static func timeline(sampleHost: Double, observedHost: Double, observedElapsed: Double) -> Double {
    observedElapsed - max(0, observedHost - sampleHost)
  }
}
