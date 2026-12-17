import Foundation

@main
struct UploadStagingTests {
  static func main() async throws {
    let ids = (0..<40).map(String.init)
    let lock = NSLock()
    var window = StagingWindow()
    DispatchQueue.concurrentPerform(iterations: 40) { _ in
      lock.withLock {
        _ = window.reserve(queued: ids, active: [], capacity: 16)
      }
    }
    precondition(window.reserved == Set(ids.prefix(16)))
    let active = window.reserved
    for id in active { window.release(id) }
    let replacements = window.reserve(queued: Array(ids.dropFirst(16)), active: active.subtracting(["0"]), capacity: 16)
    precondition(replacements == ["16"])
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let stage = StagedFile(url: url)
    defer { stage.clear() }
    let partial = Data(repeating: 1, count: 2048)
    let complete = Data(repeating: 2, count: 4096)
    try partial.write(to: url)
    try partial.write(to: stage.partial)
    do {
      try await stage.write(expectedSize: 4096) { try partial.write(to: $0) }
      fatalError("short copy accepted")
    } catch is CocoaError {}
    precondition(!FileManager.default.fileExists(atPath: stage.partial.path))
    precondition(!FileManager.default.fileExists(atPath: url.path))
    try await stage.write(expectedSize: 4096) { try complete.write(to: $0) }
    let result = try Data(contentsOf: url)
    precondition(result == complete)
    stage.clear()
    precondition(!FileManager.default.fileExists(atPath: url.path))
    print("40 staging kicks, refill and interrupted copy passed")
  }
}
