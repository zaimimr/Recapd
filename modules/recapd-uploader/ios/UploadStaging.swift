import AVFoundation
import Foundation
import ImageIO
import UniformTypeIdentifiers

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
  if UTType(type as String) == .png {
    let withoutLocation = [kCGImagePropertyGPSDictionary: kCFNull as Any] as CFDictionary
    CGImageDestinationAddImageFromSource(destination, source, 0, withoutLocation)
    guard CGImageDestinationFinalize(destination) else { return false }
  } else {
    let options = [
      kCGImageDestinationMetadata: CGImageMetadataCreateMutable(),
      kCGImageDestinationMergeMetadata: kCFBooleanTrue as Any,
      kCGImageMetadataShouldExcludeGPS: kCFBooleanTrue as Any,
    ] as CFDictionary
    guard CGImageDestinationCopyImageSource(destination, source, options, nil) else { return false }
  }
  return (try? FileManager.default.replaceItemAt(url, withItemAt: output)) != nil
}

func removeVideoLocationMetadata(at url: URL) async -> Bool {
  let asset = AVURLAsset(url: url)
  guard let metadata = try? await asset.load(.metadata),
        metadata.contains(where: { $0.identifier == .quickTimeMetadataLocationISO6709
          || $0.identifier == .quickTimeUserDataLocationISO6709
          || $0.commonKey == .commonKeyLocation }),
        let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
        let free = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
          .volumeAvailableCapacityForImportantUsage,
        free > Int64(size) + 200 * 1024 * 1024,
        let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetPassthrough)
  else { return false }
  let output = url.deletingLastPathComponent()
    .appendingPathComponent("nogps-\(url.lastPathComponent)")
  try? FileManager.default.removeItem(at: output)
  defer { try? FileManager.default.removeItem(at: output) }
  export.outputURL = output
  export.outputFileType = url.pathExtension.lowercased() == "mp4" ? .mp4 : .mov
  export.metadataItemFilter = .forSharing()
  await export.export()
  guard export.status == .completed else { return false }
  return (try? FileManager.default.replaceItemAt(url, withItemAt: output)) != nil
}
