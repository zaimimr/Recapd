import Foundation

enum TusTransfer {
  static let chunkBytes: Int64 = 6 * 1024 * 1024

  enum Action: Equatable {
    case advance(Int64)
    case retry(Int)
    case recreate
    case fail
  }

  static func next(status: Int, header: String?, head: Bool, offset: Int64, total: Int64, retries: Int) -> Action {
    if head && status == 404 { return retries < 4 ? .recreate : .fail }
    if status == 408 || status == 429 || (500...599).contains(status) || (!head && status == 409) {
      return retries < 4 ? .retry(1 << retries) : .fail
    }
    guard (head ? [200, 204].contains(status) : status == 204),
          let value = header.flatMap(Int64.init), value >= offset, value <= total,
          head || (value > offset && value - offset <= chunkBytes) else { return .fail }
    return .advance(value)
  }

  static func writeChunk(from source: URL, to destination: URL, offset: Int64, total: Int64) throws {
    guard offset >= 0, offset < total else { throw CocoaError(.fileReadCorruptFile) }
    let input = try FileHandle(forReadingFrom: source)
    defer { try? input.close() }
    try input.seek(toOffset: UInt64(offset))
    try Data().write(to: destination)
    let output = try FileHandle(forWritingTo: destination)
    defer { try? output.close() }
    var remaining = Int(min(chunkBytes, total - offset))
    while remaining > 0 {
      try autoreleasepool {
        guard let data = try input.read(upToCount: min(remaining, 128 * 1024)), !data.isEmpty else {
          throw CocoaError(.fileReadCorruptFile)
        }
        try output.write(contentsOf: data)
        remaining -= data.count
      }
    }
  }
}
