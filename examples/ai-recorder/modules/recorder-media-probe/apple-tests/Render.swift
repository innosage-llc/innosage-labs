import AVFoundation

// macOS host of the production renderer; the Expo picker keeps an open
// handle on its empty stage. Source and stage must be disposable fixtures.
@main struct Render {
  static func main() async throws {
    let args = CommandLine.arguments
    let cache = URL(fileURLWithPath: args[1])
    let stage = URL(fileURLWithPath: args[3])
    let handle = try FileHandle(forUpdating: stage)
    defer { try? handle.close() }
    var checks = 0
    do {
      let count = try await EditedMovie.render(URL(fileURLWithPath: args[2]).absoluteString,
        target: stage.absoluteString, cache: cache, start: Double(args[4])!, end: Double(args[5])!) {
        checks += 1
        if checks == Int(args[6]) { throw CancellationError() }
      }
      print("{\"bytes\":\(count)}")
    } catch let failure as EditedMovie.Failure {
      print("{\"error\":\"\(failure.rawValue)\"}")
    } catch is CancellationError {
      print("{\"error\":\"cancelled\"}")
    }
  }
}
