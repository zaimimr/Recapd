import Foundation

@main
struct TusTransferTests {
  static func main() throws {
    let mib: Int64 = 1024 * 1024
    let total = 256 * mib
    func next(_ status: Int, _ header: String?, head: Bool = false, retries: Int = 0) -> TusTransfer.Action {
      TusTransfer.next(status: status, header: header, head: head, offset: 0, total: total, retries: retries)
    }
    precondition(next(503, nil) == .retry(1))
    precondition(next(503, nil, retries: 3) == .retry(8))
    precondition(next(503, nil, retries: 4) == .fail)
    precondition(next(413, nil) == .fail)
    precondition(next(409, nil) == .retry(1))
    precondition(next(200, "4096", head: true) == .advance(4096))
    precondition(next(403, "0", head: true) == .fail)
    precondition(next(200, nil, head: true) == .fail)
    precondition(next(200, "-1", head: true) == .fail)
    precondition(next(200, String(total + 1), head: true) == .fail)
    precondition(next(204, nil) == .fail)
    precondition(next(204, "0") == .fail)
    precondition(next(404, nil, head: true) == .recreate)
    precondition(next(404, nil, head: true, retries: 4) == .fail)
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("source")
    let body = dir.appendingPathComponent("chunk")
    try Data().write(to: file)
    let source = try FileHandle(forWritingTo: file)
    for i in 0..<256 {
      try autoreleasepool {
        try source.write(contentsOf: Data(repeating: UInt8(i), count: Int(mib)))
      }
    }
    try source.close()
    var offset = 64 * mib
    while offset < total {
      try autoreleasepool {
        try TusTransfer.writeChunk(from: file, to: body, offset: offset, total: total)
        let chunk = try Data(contentsOf: body)
        precondition(chunk.count > 0 && chunk.count <= 6 * mib)
        for i in stride(from: 0, to: chunk.count, by: Int(mib)) {
          let expected = UInt8((offset + Int64(i)) / mib)
          precondition(chunk[i..<min(i + Int(mib), chunk.count)].allSatisfy { $0 == expected })
        }
        offset += Int64(chunk.count)
      }
    }
    precondition(offset == total)
    print("TUS response handling and 192 MiB resume passed")
  }
}
