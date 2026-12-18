import AVFoundation
import CoreGraphics
import ExpoModulesCore
import Foundation
import ImageIO
import Photos
import UniformTypeIdentifiers

final class UploadManager: NSObject, URLSessionDelegate, URLSessionTaskDelegate, URLSessionDataDelegate {
  static let shared = UploadManager()

  private let backgroundIdentifier = "com.zaimimran.recapd.upload.background"
  private let queueFileName = "recapd-upload-queue.json"
  private let stateDirName = "recapd-upload-state"
  private let stageDirName = "recapd-upload-stage"

  private weak var emitter: Module?

  private var supabaseUrl: String = ""
  private var anonKey: String = ""
  private var bearerToken: String = ""
  private var refreshToken: String = ""
  private var bucket: String = "event-photos"

  private let refreshLock = NSLock()
  private var refreshInFlight = false
  private var pendingRefreshWaiters: [(Bool) -> Void] = []

  // How many jobs may be staged-to-disk and in flight at once (windowed staging
  // keeps disk + memory bounded; only staged files can upload in the background).
  private var stagingWindow: Int = 16
  // Free-disk safety margin before staging another file.
  private let minFreeDiskSafetyBytes: Int64 = 200 * 1024 * 1024
  private let minFreeDiskHeadroom: Double = 2.0

  private let queueLock = NSLock()
  private var queue: [UploadJob] = []
  private var staging = StagingWindow()
  private var resumeInProgress = Set<String>()

  // Set by the AppDelegate subscriber when iOS relaunches us for background events.
  private var backgroundCompletionHandler: (() -> Void)?

  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.background(withIdentifier: backgroundIdentifier)
    config.isDiscretionary = false
    config.sessionSendsLaunchEvents = true
    config.allowsCellularAccess = true
    config.shouldUseExtendedBackgroundIdleMode = true
    config.waitsForConnectivity = true
    config.httpMaximumConnectionsPerHost = 4
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  override init() {
    super.init()
    loadQueue()
    // Touch the session so the background delegate reconnects to any tasks that
    // finished while we were suspended/killed.
    _ = session
  }

  func bind(emitter: Module) {
    self.emitter = emitter
  }

  func setBackgroundCompletionHandler(_ handler: @escaping () -> Void) {
    queueLock.lock()
    backgroundCompletionHandler = handler
    queueLock.unlock()
    kick()
  }

  func configure(_ config: UploaderConfig) {
    queueLock.lock()
    supabaseUrl = config.supabaseUrl
    anonKey = config.anonKey
    bearerToken = config.bearerToken
    if !config.refreshToken.isEmpty {
      refreshToken = config.refreshToken
    }
    bucket = config.bucket
    queueLock.unlock()
    kick()
  }

  func enqueue(items: [UploadItemInput]) throws -> [String] {
    queueLock.lock()
    var ids: [String] = []
    for item in items {
      if queue.contains(where: { $0.uploadId == item.uploadId }) {
        ids.append(item.uploadId)
        continue
      }
      queue.append(UploadJob(input: item))
      ids.append(item.uploadId)
    }
    persistLocked()
    queueLock.unlock()
    kick()
    return ids
  }

  func cancel(uploadId: String) {
    queueLock.lock()
    let cancelled = queue.first { $0.uploadId == uploadId }
    queue.removeAll { $0.uploadId == uploadId }
    resumeInProgress.remove(uploadId)
    persistLocked()
    queueLock.unlock()
    if let cancelled { removeStagedFile(cancelled) }
    kick()
    session.getAllTasks { tasks in
      for task in tasks where self.jobId(of: task) == uploadId {
        task.cancel()
      }
    }
  }

  func clearFailed() {
    queueLock.lock()
    let failed = queue.filter { $0.phase == .failed }
    queue.removeAll { $0.phase == .failed }
    persistLocked()
    queueLock.unlock()
    for job in failed { removeStagedFile(job) }
  }

  func retry(uploadId: String) {
    queueLock.lock()
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].phase = queue[idx].stagedPath != nil ? .staged : .queued
      queue[idx].lastError = nil
      queue[idx].attemptCount = 0
      queue[idx].authRetried = false
      queue[idx].verifyAttempts = 0
    }
    persistLocked()
    queueLock.unlock()
    kick()
  }

  func kick() {
    DispatchQueue.global(qos: .utility).async { [weak self] in
      self?.pump()
    }
  }

  func snapshot() -> [String: Any] {
    queueLock.lock()
    defer { queueLock.unlock() }
    let items = queue.map { job -> [String: Any] in
      [
        "uploadId": job.uploadId,
        "status": job.phase.rawValue,
        "objectName": job.objectName,
        "mediaType": job.mediaType,
        "eventId": job.eventId,
        "userId": job.userId,
        "bytesUploaded": job.offset,
        "totalBytes": job.totalBytes,
        "lastError": job.lastError ?? NSNull(),
        "attemptCount": job.attemptCount
      ]
    }
    return ["items": items]
  }

  // MARK: - Pump (foreground-driven staging + chain start)

  private func pump() {
    queueLock.lock()
    guard !supabaseUrl.isEmpty, !bearerToken.isEmpty else {
      queueLock.unlock()
      return
    }
    let active = Set(queue.filter {
      $0.phase != .queued && $0.phase != .completed && $0.phase != .failed
    }.map(\.uploadId))
    let queued = queue.filter { $0.phase == .queued }
    let selected = staging.reserve(queued: queued.map(\.uploadId), active: active, capacity: stagingWindow)
    queueLock.unlock()

    for job in queued where selected.contains(job.uploadId) {
      Task { await stageAndStart(job) }
    }

    resumeOrphans()
  }

  private func resumeOrphans() {
    guard configReady() else { return }
    session.getAllTasks { [weak self] tasks in
      guard let self = self else { return }
      let live = Set(tasks.compactMap { self.jobId(of: $0) })
      self.queueLock.lock()
      let candidates = self.queue.filter { job in
        !live.contains(job.uploadId) &&
        !self.staging.reserved.contains(job.uploadId) &&
        !self.resumeInProgress.contains(job.uploadId) &&
        (job.phase == .staged || job.phase == .checking ||
         job.phase == .uploading || job.phase == .verifying || job.phase == .recording)
      }
      candidates.forEach { self.resumeInProgress.insert($0.uploadId) }
      self.queueLock.unlock()

      for job in candidates {
        if job.tusUrl != nil {
          self.startHead(job)
        } else {
          self.startCreate(job)
        }
      }
    }
  }

  private func countTransferRetry(_ uploadId: String) {
    queueLock.lock()
    defer { queueLock.unlock() }
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].attemptCount += 1
      persistLocked()
    }
  }

  // MARK: - Staging (PHAsset / file -> disk). Foreground / wake-window only.

  private func stageAndStart(_ job: UploadJob) async {
    defer {
      queueLock.lock()
      staging.release(job.uploadId)
      queueLock.unlock()
      kick()
    }
    do {
      let staged = try await materialize(job: job)
      let attrs = try FileManager.default.attributesOfItem(atPath: staged.path)
      let size = (attrs[.size] as? NSNumber)?.int64Value ?? 0
      if size <= 0 { throw UploaderError.assetUnavailable("staged file empty") }
      guard jobById(job.uploadId) != nil else { removeStagedFile(job); return }

      let thumbnailPath = await generateAndUploadThumbnail(for: job, stagedFile: staged)

      queueLock.lock()
      guard let idx = queue.firstIndex(where: { $0.uploadId == job.uploadId }) else {
        queueLock.unlock()
        try? FileManager.default.removeItem(at: staged)
        return
      }
      queue[idx].stagedPath = staged.path
      queue[idx].totalBytes = size
      if let thumbnailPath = thumbnailPath {
        queue[idx].thumbnailPath = thumbnailPath
      }
      queue[idx].phase = .staged
      let started = queue[idx]
      persistLocked()
      queueLock.unlock()

      startCreate(started)
    } catch {
      removeStagedFile(job)
      if jobById(job.uploadId) != nil { finishFailure(uploadId: job.uploadId, error: error) }
    }
  }

  // MARK: - Thumbnail (best-effort, MUST never fail or delay the original)

  private func thumbnailObjectName(for job: UploadJob) -> String {
    let ns = job.objectName as NSString
    let base = ns.deletingPathExtension
    return "\(base)_thumb.jpg"
  }

  private func generateAndUploadThumbnail(for job: UploadJob, stagedFile: URL) async -> String? {
    do {
      let isVideo = job.contentType.hasPrefix("video/")
      let jpeg = isVideo
        ? videoFrameJpeg(from: stagedFile, maxPixelSize: 512, quality: 0.6)
        : downsampledJpeg(from: stagedFile, maxPixelSize: 512, quality: 0.6)
      guard let jpeg = jpeg else {
        return nil
      }
      let path = thumbnailObjectName(for: job)
      try await uploadThumbnailData(jpeg, objectName: path)
      return path
    } catch {
      NSLog("[recapd-uploader] thumbnail best-effort failed for %@: %@", job.uploadId, "\(error)")
      return nil
    }
  }

  private func videoFrameJpeg(from fileURL: URL, maxPixelSize: Int, quality: CGFloat) -> Data? {
    let asset = AVURLAsset(url: fileURL)
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: maxPixelSize, height: maxPixelSize)
    generator.requestedTimeToleranceBefore = CMTime(seconds: 1, preferredTimescale: 600)
    generator.requestedTimeToleranceAfter = CMTime(seconds: 1, preferredTimescale: 600)
    let time = CMTime(seconds: 0.1, preferredTimescale: 600)
    guard let cgImage = try? generator.copyCGImage(at: time, actualTime: nil) else {
      return nil
    }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(
      data, UTType.jpeg.identifier as CFString, 1, nil
    ) else {
      return nil
    }
    let destOptions = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
    CGImageDestinationAddImage(destination, cgImage, destOptions)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return data as Data
  }

  private func downsampledJpeg(from fileURL: URL, maxPixelSize: Int, quality: CGFloat) -> Data? {
    let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithURL(fileURL as CFURL, sourceOptions) else {
      return nil
    }
    let thumbOptions = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
    ] as CFDictionary
    guard let cgThumb = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions) else {
      return nil
    }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(
      data, UTType.jpeg.identifier as CFString, 1, nil
    ) else {
      return nil
    }
    let destOptions = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
    CGImageDestinationAddImage(destination, cgThumb, destOptions)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return data as Data
  }

  private func uploadThumbnailData(_ data: Data, objectName: String) async throws {
    queueLock.lock()
    let baseUrl = supabaseUrl
    let token = bearerToken
    let apiKey = anonKey
    queueLock.unlock()
    guard let url = URL(string: "\(baseUrl)/storage/v1/object/thumbnails/\(escape(objectName))") else {
      throw UploaderError.config("invalid thumbnail URL")
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue(apiKey, forHTTPHeaderField: "apikey")
    request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
    request.setValue("3600", forHTTPHeaderField: "Cache-Control")
    request.timeoutInterval = 30
    let config = URLSessionConfiguration.ephemeral
    let session = URLSession(configuration: config)
    let (_, response) = try await session.upload(for: request, from: data)
    guard let http = response as? HTTPURLResponse else {
      throw UploaderError.tus("thumbnail upload: no HTTP response")
    }
    if http.statusCode == 409 {
      return
    }
    guard (200..<300).contains(http.statusCode) else {
      throw UploaderError.tus("thumbnail upload HTTP \(http.statusCode)")
    }
  }

  private func stagedFile(_ job: UploadJob) -> StagedFile {
    let cacheDir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(stageDirName, isDirectory: true)
    try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
    let ext = (job.objectName as NSString).pathExtension.lowercased()
    let staged = cacheDir.appendingPathComponent("\(job.uploadId).\(ext.isEmpty ? "bin" : ext)")

    return StagedFile(url: staged)
  }

  private func materialize(job: UploadJob) async throws -> URL {
    let stage = stagedFile(job)
    let declaredSize = Int64(job.fileSizeBytes ?? 0)
    let assetId = job.assetIdentifier ?? ""
    if !assetId.isEmpty {
      try ensureFreeDiskFor(max(0, declaredSize))
      try await stage.write(expectedSize: declaredSize > 0 ? declaredSize : nil) { destination in
        try await streamPHAsset(assetId: assetId, to: destination, mediaType: job.mediaType)
      }
    } else if let fileUri = job.fileUri, !fileUri.isEmpty {
      let source = URL(string: fileUri).flatMap { $0.isFileURL ? $0 : nil } ?? URL(fileURLWithPath: fileUri)
      let size = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      try ensureFreeDiskFor(Int64(size))
      try await stage.write(expectedSize: Int64(size)) { destination in
        try FileManager.default.copyItem(at: source, to: destination)
      }
    } else {
      throw UploaderError.invalidInput("missing asset identifier or file URI")
    }
    if job.mediaType == "video" {
      _ = await removeVideoLocationMetadata(at: stage.url)
    } else {
      _ = removeLocationMetadata(at: stage.url)
    }
    return stage.url
  }

  private func streamPHAsset(assetId: String, to destination: URL, mediaType: String) async throws {
    let fetched = PHAsset.fetchAssets(withLocalIdentifiers: [assetId], options: nil)
    guard let asset = fetched.firstObject else {
      throw UploaderError.assetUnavailable("PHAsset not found: \(assetId)")
    }
    let resources = PHAssetResource.assetResources(for: asset)
    let target: PHAssetResource?
    if mediaType == "video" {
      target = resources.first(where: { $0.type == .video }) ?? resources.first(where: { $0.type == .fullSizeVideo })
    } else {
      target = resources.first(where: { $0.type == .photo }) ?? resources.first(where: { $0.type == .fullSizePhoto })
    }
    guard let resource = target ?? resources.first else {
      throw UploaderError.assetUnavailable("no resource on asset")
    }

    try? FileManager.default.removeItem(at: destination)
    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = true

    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
      PHAssetResourceManager.default().writeData(for: resource, toFile: destination, options: options) { error in
        if let error = error {
          cont.resume(throwing: UploaderError.assetUnavailable("PHAssetResource write failed: \(error.localizedDescription)"))
        } else {
          cont.resume()
        }
      }
    }
  }

  // MARK: - Background task chain (create -> patch -> verify -> record)

  private func startCreate(_ job: UploadJob) {
    guard configReady() else { deferUntilConfigured(job.uploadId); return }
    setPhase(job.uploadId, .creating)
    guard let url = apiURL("/storage/v1/upload/resumable") else {
      finishFailure(uploadId: job.uploadId, error: UploaderError.config("invalid supabaseUrl"))
      return
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
    request.setValue("\(job.totalBytes)", forHTTPHeaderField: "Upload-Length")
    let metadata = [
      "bucketName \(b64(bucket))",
      "objectName \(b64(job.objectName))",
      "contentType \(b64(job.contentType))",
      "cacheControl \(b64("3600"))"
    ].joined(separator: ",")
    request.setValue(metadata, forHTTPHeaderField: "Upload-Metadata")
    authorize(&request)
    startTask(request, job: job, phase: .creating, bodyFile: emptyBodyFile())
  }

  private func startHead(_ job: UploadJob) {
    guard configReady() else { deferUntilConfigured(job.uploadId); return }
    setPhase(job.uploadId, .checking)
    guard let tus = job.tusUrl, let url = URL(string: tus), url.scheme != nil else {
      // No tus url yet -> (re)create.
      startCreate(job)
      return
    }
    var request = URLRequest(url: url)
    request.httpMethod = "HEAD"
    request.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
    authorize(&request)
    startTask(request, job: job, phase: .checking, bodyFile: nil)
  }

  private func startPatch(_ job: UploadJob) {
    guard configReady() else { deferUntilConfigured(job.uploadId); return }
    guard let tus = job.tusUrl, let url = URL(string: tus), url.scheme != nil,
          let stagedPath = job.stagedPath else {
      finishFailure(uploadId: job.uploadId, error: UploaderError.tus("missing tus url or staged file"))
      return
    }
    setPhase(job.uploadId, .uploading)
    let stagedURL = URL(fileURLWithPath: stagedPath)
    let bodyFile: URL
    if job.offset > 0 || job.totalBytes > TusTransfer.chunkBytes {
      bodyFile = sliceURL(job.uploadId)
      do {
        try TusTransfer.writeChunk(from: stagedURL, to: bodyFile, offset: job.offset, total: job.totalBytes)
      } catch {
        finishFailure(uploadId: job.uploadId, error: error)
        return
      }
    } else {
      bodyFile = stagedURL
    }
    var request = URLRequest(url: url)
    request.httpMethod = "PATCH"
    request.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
    request.setValue("application/offset+octet-stream", forHTTPHeaderField: "Content-Type")
    request.setValue("\(job.offset)", forHTTPHeaderField: "Upload-Offset")
    authorize(&request)
    startTask(request, job: job, phase: .uploading, bodyFile: bodyFile)
  }

  private func startVerify(_ job: UploadJob) {
    guard configReady() else { deferUntilConfigured(job.uploadId); return }
    setPhase(job.uploadId, .verifying)
    guard let url = apiURL("/storage/v1/object/info/\(bucket)/\(escape(job.objectName))") else {
      finishFailure(uploadId: job.uploadId, error: UploaderError.config("invalid verify URL"))
      return
    }
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    authorize(&request)
    startTask(request, job: job, phase: .verifying, bodyFile: nil)
  }

  private func startRecord(_ job: UploadJob) {
    guard configReady() else { deferUntilConfigured(job.uploadId); return }
    setPhase(job.uploadId, .recording)
    guard let url = apiURL("/rest/v1/media_items"),
          let bodyFile = mediaItemBodyFile(job) else {
      finishFailure(uploadId: job.uploadId, error: UploaderError.config("invalid record request"))
      return
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("return=minimal", forHTTPHeaderField: "Prefer")
    authorize(&request)
    startTask(request, job: job, phase: .recording, bodyFile: bodyFile)
  }

  private func startTask(_ request: URLRequest, job: UploadJob, phase: UploadPhase, bodyFile: URL?) {
    let task: URLSessionTask
    if let bodyFile = bodyFile {
      task = session.uploadTask(with: request, fromFile: bodyFile)
    } else {
      // Background sessions don't support data tasks; HEAD/GET ride a download task.
      task = session.downloadTask(with: request)
    }
    queueLock.lock()
    guard queue.contains(where: { $0.uploadId == job.uploadId }) else {
      queueLock.unlock()
      task.cancel()
      removeStagedFile(job)
      return
    }
    defer { queueLock.unlock() }
    task.taskDescription = "\(job.uploadId)|\(phase.rawValue)"
    task.resume()
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    // We only need status/headers (read in didCompleteWithError); ignore the body.
  }

  // MARK: - Delegate routing

  private func jobId(of task: URLSessionTask) -> String? {
    task.taskDescription?.components(separatedBy: "|").first
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let desc = task.taskDescription else { return }
    let parts = desc.components(separatedBy: "|")
    guard parts.count == 2, let phase = UploadPhase(rawValue: parts[1]) else { return }
    let uploadId = parts[0]
    if phase == .uploading { cleanupSlice(uploadId) }

    queueLock.lock()
    guard let job = queue.first(where: { $0.uploadId == uploadId }) else {
      queueLock.unlock()
      return
    }
    resumeInProgress.insert(uploadId)
    queueLock.unlock()

    if let error = error {
      if (phase == .checking || phase == .uploading),
         let networkError = error as? URLError,
         [.timedOut, .networkConnectionLost, .notConnectedToInternet, .cannotConnectToHost].contains(networkError.code) {
        handleTransfer(job, phase: phase, status: 503, header: nil)
        return
      }
      finishFailure(uploadId: uploadId, error: error)
      return
    }
    guard let http = task.response as? HTTPURLResponse else {
      finishFailure(uploadId: uploadId, error: UploaderError.tus("no response in \(phase.rawValue)"))
      return
    }

    if [400, 401, 403].contains(http.statusCode),
       !job.authRetried,
       !refreshToken.isEmpty,
       shouldAttemptAuthRefresh(statusCode: http.statusCode) {
      setAuthRetried(uploadId)
      refreshAccessToken { [weak self] ok in
        guard let self = self else { return }
        if ok, let updated = self.jobById(uploadId) {
          self.restartPhase(updated, phase: phase)
        } else {
          self.finishFailure(
            uploadId: uploadId,
            error: UploaderError.tus("\(phase.rawValue) status \(http.statusCode) (auth refresh failed)")
          )
        }
      }
      return
    }

    switch phase {
    case .creating:
      guard http.statusCode == 201, let location = http.value(forHTTPHeaderField: "Location") else {
        finishFailure(uploadId: uploadId, error: UploaderError.tus("create status \(http.statusCode)"))
        return
      }
      let tusUrl = absoluteTusUrl(location)
      setTusUrl(uploadId, tusUrl)
      if let updated = jobById(uploadId) { startPatch(updated) }

    case .checking, .uploading:
      handleTransfer(job, phase: phase, status: http.statusCode, header: http.value(forHTTPHeaderField: "Upload-Offset"))

    case .verifying:
      guard (200..<300).contains(http.statusCode) else {
        let attempts = bumpVerifyAttempts(uploadId)
        if attempts <= 4 {
          DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + Double(attempts) * 1.5) {
            [weak self] in
            guard let self, let job = self.jobById(uploadId) else { return }
            self.startVerify(job)
          }
          return
        }
        finishFailure(uploadId: uploadId, error: UploaderError.tus("verify status \(http.statusCode)"))
        return
      }
      if let updated = jobById(uploadId) { startRecord(updated) }

    case .recording:
      guard (200..<300).contains(http.statusCode) else {
        finishFailure(uploadId: uploadId, error: UploaderError.tus("record status \(http.statusCode)"))
        return
      }
      finishSuccess(uploadId: uploadId)

    default:
      break
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    guard let uploadId = jobId(of: task), task.taskDescription?.hasSuffix("uploading") == true else { return }
    if let job = jobById(uploadId) {
      emitProgress(uploadId: uploadId, bytes: job.offset + totalBytesSent, total: job.totalBytes)
    }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    queueLock.lock()
    let handler = backgroundCompletionHandler
    backgroundCompletionHandler = nil
    queueLock.unlock()
    DispatchQueue.main.async { handler?() }
  }

  // MARK: - Completion

  private func finishSuccess(uploadId: String) {
    queueLock.lock()
    let objectName = queue.first(where: { $0.uploadId == uploadId })?.objectName ?? ""
    let job = queue.first(where: { $0.uploadId == uploadId })
    queue.removeAll { $0.uploadId == uploadId }
    resumeInProgress.remove(uploadId)
    persistLocked()
    queueLock.unlock()
    if let job = job { removeStagedFile(job) }
    emitter?.sendEvent("onItemCompleted", [
      "uploadId": uploadId,
      "objectName": objectName,
      "recorded": true
    ])
    kick()
  }

  private func finishFailure(uploadId: String, error: Error) {
    cleanupSlice(uploadId)
    queueLock.lock()
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].phase = .failed
      queue[idx].lastError = error.localizedDescription
    }
    resumeInProgress.remove(uploadId)
    persistLocked()
    queueLock.unlock()
    emitter?.sendEvent("onItemFailed", [
      "uploadId": uploadId,
      "error": error.localizedDescription
    ])
    kick()
  }

  private func emitProgress(uploadId: String, bytes: Int64, total: Int64) {
    emitter?.sendEvent("onProgress", [
      "uploadId": uploadId,
      "bytesUploaded": bytes,
      "totalBytes": total
    ])
  }

  // MARK: - Job state mutation helpers

  private func jobById(_ uploadId: String) -> UploadJob? {
    queueLock.lock(); defer { queueLock.unlock() }
    return queue.first(where: { $0.uploadId == uploadId })
  }

  private func handleTransfer(_ job: UploadJob, phase: UploadPhase, status: Int, header: String?) {
    let id = job.uploadId
    switch TusTransfer.next(status: status, header: header, head: phase == .checking,
                            offset: job.offset, total: job.totalBytes, retries: job.attemptCount) {
    case .fail:
      finishFailure(uploadId: id, error: UploaderError.tus("\(phase.rawValue) status \(status) or invalid offset"))
    case .retry(let delay):
      countTransferRetry(id)
      DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + .seconds(delay)) { [weak self] in
        guard let self, let current = self.jobById(id), current.phase == phase else { return }
        self.startHead(current)
      }
    case .recreate:
      countTransferRetry(id)
      setTusUrl(id, nil)
      setOffset(id, 0)
      if let updated = jobById(id) { startCreate(updated) }
    case .advance(let offset):
      setOffset(id, offset)
      guard let updated = jobById(id) else { return }
      emitProgress(uploadId: id, bytes: offset, total: updated.totalBytes)
      if offset == updated.totalBytes { startVerify(updated) } else { startPatch(updated) }
    }
  }

  private func setPhase(_ uploadId: String, _ phase: UploadPhase) {
    queueLock.lock()
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].phase = phase
      persistLocked()
    }
    queueLock.unlock()
  }

  private func setTusUrl(_ uploadId: String, _ tusUrl: String?) {
    queueLock.lock()
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].tusUrl = tusUrl
      persistLocked()
    }
    queueLock.unlock()
  }

  private func setOffset(_ uploadId: String, _ offset: Int64) {
    queueLock.lock()
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].offset = offset
      persistLocked()
    }
    queueLock.unlock()
  }

  private func setAuthRetried(_ uploadId: String) {
    queueLock.lock()
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].authRetried = true
    }
    queueLock.unlock()
  }

  private func bumpVerifyAttempts(_ uploadId: String) -> Int {
    queueLock.lock(); defer { queueLock.unlock() }
    guard let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) else { return Int.max }
    queue[idx].verifyAttempts += 1
    persistLocked()
    return queue[idx].verifyAttempts
  }

  private func restartPhase(_ job: UploadJob, phase: UploadPhase) {
    switch phase {
    case .creating: startCreate(job)
    case .checking, .uploading: startHead(job)
    case .verifying: startVerify(job)
    case .recording: startRecord(job)
    default: startHead(job)
    }
  }

  private func refreshAccessToken(completion: @escaping (Bool) -> Void) {
    refreshLock.lock()
    if refreshInFlight {
      pendingRefreshWaiters.append(completion)
      refreshLock.unlock()
      return
    }
    refreshInFlight = true
    pendingRefreshWaiters.append(completion)
    refreshLock.unlock()

    queueLock.lock()
    let token = refreshToken
    let key = anonKey
    let base = supabaseUrl
    queueLock.unlock()

    guard !token.isEmpty, !base.isEmpty,
          let url = URL(string: "\(base)/auth/v1/token?grant_type=refresh_token") else {
      resolveRefreshWaiters(false)
      return
    }

    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue(key, forHTTPHeaderField: "apikey")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(withJSONObject: ["refresh_token": token])
    request.timeoutInterval = 30

    URLSession(configuration: .ephemeral).dataTask(with: request) { [weak self] data, response, _ in
      guard let self = self else { return }
      guard let data = data,
            let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let access = json["access_token"] as? String, !access.isEmpty else {
        self.resolveRefreshWaiters(false)
        return
      }
      self.queueLock.lock()
      self.bearerToken = access
      var rotatedRefresh = self.refreshToken
      if let newRefresh = json["refresh_token"] as? String, !newRefresh.isEmpty {
        self.refreshToken = newRefresh
        rotatedRefresh = newRefresh
      }
      self.queueLock.unlock()
      let expiresIn = (json["expires_in"] as? NSNumber)?.intValue ?? 3600
      self.emitTokenRefreshed(accessToken: access, refreshToken: rotatedRefresh, expiresIn: expiresIn)
      self.resolveRefreshWaiters(true)
    }.resume()
  }

  private func emitTokenRefreshed(accessToken: String, refreshToken: String, expiresIn: Int) {
    emitter?.sendEvent("onTokenRefreshed", [
      "accessToken": accessToken,
      "refreshToken": refreshToken,
      "expiresIn": expiresIn
    ])
  }

  private func shouldAttemptAuthRefresh(statusCode: Int) -> Bool {
    if statusCode == 401 { return true }
    queueLock.lock()
    let token = bearerToken
    queueLock.unlock()
    guard let expiry = jwtExpiry(token) else { return true }
    return expiry.timeIntervalSinceNow < 60
  }

  private func jwtExpiry(_ token: String) -> Date? {
    let segments = token.components(separatedBy: ".")
    guard segments.count == 3 else { return nil }
    var payload = segments[1]
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    while payload.count % 4 != 0 { payload += "=" }
    guard let data = Data(base64Encoded: payload),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let exp = (json["exp"] as? NSNumber)?.doubleValue else {
      return nil
    }
    return Date(timeIntervalSince1970: exp)
  }

  private func resolveRefreshWaiters(_ success: Bool) {
    refreshLock.lock()
    let waiters = pendingRefreshWaiters
    pendingRefreshWaiters.removeAll()
    refreshInFlight = false
    refreshLock.unlock()
    for waiter in waiters {
      waiter(success)
    }
  }

  // MARK: - Helpers

  private func authorize(_ request: inout URLRequest) {
    request.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
    request.setValue(anonKey, forHTTPHeaderField: "apikey")
  }

  private func absoluteTusUrl(_ location: String) -> String {
    if location.hasPrefix("http") { return location }
    return "\(supabaseUrl)\(location.hasPrefix("/") ? "" : "/")\(location)"
  }

  private func emptyBodyFile() -> URL {
    let dir = FileManager.default.temporaryDirectory
    let url = dir.appendingPathComponent("recapd-empty-body")
    if !FileManager.default.fileExists(atPath: url.path) {
      FileManager.default.createFile(atPath: url.path, contents: Data())
    }
    return url
  }

  private func sliceURL(_ uploadId: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("\(uploadId)-resume.bin")
  }

  private func cleanupSlice(_ uploadId: String) {
    try? FileManager.default.removeItem(at: sliceURL(uploadId))
  }

  private func mediaItemBodyFile(_ job: UploadJob) -> URL? {
    var payload: [String: Any] = [
      "event_id": job.eventId,
      "uploaded_by_user_id": job.userId,
      "captured_at": job.capturedAt,
      "media_type": job.mediaType,
      "width": job.width,
      "height": job.height,
      "storage_path": job.objectName,
      "visibility": "shared"
    ]
    payload["duration_milliseconds"] = job.mediaType == "video" ? job.durationMs : NSNull()
    payload["file_size_bytes"] = job.fileSizeBytes ?? NSNull()
    payload["thumbnail_path"] = job.thumbnailPath ?? NSNull()
    payload["latitude"] = job.latitude ?? NSNull()
    payload["longitude"] = job.longitude ?? NSNull()
    guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(job.uploadId)-record.json")
    do {
      try data.write(to: url, options: .atomic)
      return url
    } catch {
      return nil
    }
  }

  private func removeStagedFile(_ job: UploadJob) {
    stagedFile(job).clear()
    cleanupSlice(job.uploadId)
    let record = FileManager.default.temporaryDirectory.appendingPathComponent("\(job.uploadId)-record.json")
    try? FileManager.default.removeItem(at: record)
  }

  private func ensureFreeDiskFor(_ size: Int64) throws {
    let url = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    guard let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
          let free = values.volumeAvailableCapacityForImportantUsage else {
      return
    }
    let required = Int64(Double(size) * minFreeDiskHeadroom) + minFreeDiskSafetyBytes
    if free < required {
      throw UploaderError.disk("not enough free space (need \(required), have \(free))")
    }
  }

  private func configReady() -> Bool {
    queueLock.lock(); defer { queueLock.unlock() }
    return !supabaseUrl.isEmpty && !bearerToken.isEmpty
  }

  private func apiURL(_ path: String) -> URL? {
    guard !supabaseUrl.isEmpty,
          let url = URL(string: "\(supabaseUrl)\(path)"),
          url.scheme != nil else { return nil }
    return url
  }

  private func deferUntilConfigured(_ uploadId: String) {
    queueLock.lock()
    if let idx = queue.firstIndex(where: { $0.uploadId == uploadId }) {
      queue[idx].phase = queue[idx].tusUrl != nil ? .checking : .staged
    }
    resumeInProgress.remove(uploadId)
    persistLocked()
    queueLock.unlock()
  }

  private func b64(_ s: String) -> String {
    Data(s.utf8).base64EncodedString()
  }

  private func escape(_ s: String) -> String {
    s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? s
  }

  // MARK: - Persistence

  private func queueFileURL() -> URL {
    let docs = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(stateDirName, isDirectory: true)
    try? FileManager.default.createDirectory(at: docs, withIntermediateDirectories: true)
    return docs.appendingPathComponent(queueFileName)
  }

  private func persistLocked() {
    let payload = queue.map { $0.toDict() }
    if let data = try? JSONSerialization.data(withJSONObject: payload) {
      try? data.write(to: queueFileURL(), options: .atomic)
    }
  }

  private func loadQueue() {
    guard let data = try? Data(contentsOf: queueFileURL()),
          let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return }
    queue = arr.compactMap { UploadJob.fromDict($0) }
    // Any job that was mid-flight when we were killed: re-check offset and resume.
    for idx in queue.indices {
      switch queue[idx].phase {
      case .creating, .checking, .uploading, .verifying, .recording:
        queue[idx].phase = queue[idx].tusUrl != nil ? .checking : .staged
      default:
        break
      }
    }
  }
}

enum UploaderError: LocalizedError {
  case invalidInput(String)
  case assetUnavailable(String)
  case tus(String)
  case config(String)
  case disk(String)

  var errorDescription: String? {
    switch self {
    case .invalidInput(let s): return "InvalidInput: \(s)"
    case .assetUnavailable(let s): return "AssetUnavailable: \(s)"
    case .tus(let s): return "Tus: \(s)"
    case .config(let s): return "Config: \(s)"
    case .disk(let s): return "Disk: \(s)"
    }
  }
}

enum UploadPhase: String, Codable {
  case queued
  case staged
  case creating
  case checking
  case uploading
  case verifying
  case recording
  case completed
  case failed
}

struct UploadJob {
  let uploadId: String
  let assetIdentifier: String?
  let fileUri: String?
  let objectName: String
  let contentType: String
  let mediaType: String
  let eventId: String
  let userId: String
  let fileFingerprint: String

  let capturedAt: String
  let width: Int
  let height: Int
  let durationMs: Int
  let latitude: Double?
  let longitude: Double?
  let fileSizeBytes: Int?
  var thumbnailPath: String?

  var phase: UploadPhase
  var tusUrl: String?
  var offset: Int64
  var totalBytes: Int64
  var stagedPath: String?
  var lastError: String?
  var attemptCount: Int
  var authRetried: Bool = false
  var verifyAttempts: Int = 0

  init(input: UploadItemInput) {
    self.uploadId = input.uploadId
    self.assetIdentifier = input.assetIdentifier
    self.fileUri = input.fileUri
    self.objectName = input.objectName
    self.contentType = input.contentType
    self.mediaType = input.mediaType
    self.eventId = input.eventId
    self.userId = input.userId
    self.fileFingerprint = input.fileFingerprint
    self.capturedAt = input.capturedAt
    self.width = input.width
    self.height = input.height
    self.durationMs = input.durationMs
    self.latitude = input.latitude
    self.longitude = input.longitude
    self.fileSizeBytes = input.fileSizeBytes
    self.thumbnailPath = input.thumbnailPath
    self.phase = .queued
    self.tusUrl = nil
    self.offset = 0
    self.totalBytes = 0
    self.stagedPath = nil
    self.lastError = nil
    self.attemptCount = 0
  }

  private init(dict d: [String: Any]) {
    uploadId = d["uploadId"] as? String ?? ""
    assetIdentifier = (d["assetIdentifier"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    fileUri = (d["fileUri"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    objectName = d["objectName"] as? String ?? ""
    contentType = d["contentType"] as? String ?? "application/octet-stream"
    mediaType = d["mediaType"] as? String ?? "photo"
    eventId = d["eventId"] as? String ?? ""
    userId = d["userId"] as? String ?? ""
    fileFingerprint = d["fileFingerprint"] as? String ?? ""
    capturedAt = d["capturedAt"] as? String ?? ""
    width = (d["width"] as? NSNumber)?.intValue ?? 0
    height = (d["height"] as? NSNumber)?.intValue ?? 0
    durationMs = (d["durationMs"] as? NSNumber)?.intValue ?? 0
    latitude = (d["latitude"] as? NSNumber)?.doubleValue
    longitude = (d["longitude"] as? NSNumber)?.doubleValue
    fileSizeBytes = (d["fileSizeBytes"] as? NSNumber)?.intValue
    thumbnailPath = (d["thumbnailPath"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    phase = UploadPhase(rawValue: d["phase"] as? String ?? "queued") ?? .queued
    tusUrl = (d["tusUrl"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    offset = (d["offset"] as? NSNumber)?.int64Value ?? 0
    totalBytes = (d["totalBytes"] as? NSNumber)?.int64Value ?? 0
    stagedPath = (d["stagedPath"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    lastError = (d["lastError"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    attemptCount = (d["attemptCount"] as? NSNumber)?.intValue ?? 0
    verifyAttempts = (d["verifyAttempts"] as? NSNumber)?.intValue ?? 0
  }

  func toDict() -> [String: Any] {
    [
      "uploadId": uploadId,
      "assetIdentifier": assetIdentifier ?? "",
      "fileUri": fileUri ?? "",
      "objectName": objectName,
      "contentType": contentType,
      "mediaType": mediaType,
      "eventId": eventId,
      "userId": userId,
      "fileFingerprint": fileFingerprint,
      "capturedAt": capturedAt,
      "width": width,
      "height": height,
      "durationMs": durationMs,
      "latitude": latitude ?? NSNull(),
      "longitude": longitude ?? NSNull(),
      "fileSizeBytes": fileSizeBytes ?? NSNull(),
      "thumbnailPath": thumbnailPath ?? "",
      "phase": phase.rawValue,
      "tusUrl": tusUrl ?? "",
      "offset": offset,
      "totalBytes": totalBytes,
      "stagedPath": stagedPath ?? "",
      "lastError": lastError ?? "",
      "attemptCount": attemptCount,
      "verifyAttempts": verifyAttempts
    ]
  }

  static func fromDict(_ d: [String: Any]) -> UploadJob? {
    guard let uploadId = d["uploadId"] as? String, !uploadId.isEmpty,
          let objectName = d["objectName"] as? String, !objectName.isEmpty else { return nil }
    _ = objectName
    return UploadJob(dict: d)
  }
}
