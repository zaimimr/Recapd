import Foundation

struct StagingWindow {
  private(set) var reserved = Set<String>()

  mutating func reserve(queued: [String], active: Set<String>, capacity: Int) -> Set<String> {
    let available = max(0, capacity - active.union(reserved).count)
    let selected = Set(queued.filter { !reserved.contains($0) }.prefix(available))
    reserved.formUnion(selected)
    return selected
  }

  mutating func release(_ id: String) {
    reserved.remove(id)
  }
}

struct StagedFile {
  let url: URL
  var partial: URL { url.appendingPathExtension("partial") }

  func clear() {
    try? FileManager.default.removeItem(at: partial)
    try? FileManager.default.removeItem(at: url)
  }

  func write(expectedSize: Int64?, copy: (URL) async throws -> Void) async throws {
    clear()
    defer { try? FileManager.default.removeItem(at: partial) }
    try await copy(partial)
    let attributes = try FileManager.default.attributesOfItem(atPath: partial.path)
    let size = (attributes[.size] as? NSNumber)?.int64Value ?? 0
    guard size > 0, expectedSize == nil || expectedSize == size else {
      throw CocoaError(.fileReadCorruptFile)
    }
    try FileManager.default.moveItem(at: partial, to: url)
  }
}
