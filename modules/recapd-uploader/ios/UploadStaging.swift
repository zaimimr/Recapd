import Foundation
import ImageIO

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

func removeLocationMetadata(at url: URL) -> Bool {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let type = CGImageSourceGetType(source),
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        properties[kCGImagePropertyGPSDictionary] != nil
  else { return false }
  let output = url.appendingPathExtension("nogps")
  defer { try? FileManager.default.removeItem(at: output) }
  guard let destination = CGImageDestinationCreateWithURL(
    output as CFURL, type, CGImageSourceGetCount(source), nil
  ) else { return false }
  let options = [
    kCGImageDestinationMetadata: CGImageMetadataCreateMutable(),
    kCGImageDestinationMergeMetadata: kCFBooleanTrue as Any,
    kCGImageMetadataShouldExcludeGPS: kCFBooleanTrue as Any,
  ] as CFDictionary
  guard CGImageDestinationCopyImageSource(destination, source, options, nil) else { return false }
  return (try? FileManager.default.replaceItemAt(url, withItemAt: output)) != nil
}
