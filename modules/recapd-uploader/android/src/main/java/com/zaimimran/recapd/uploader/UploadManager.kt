package com.zaimimran.recapd.uploader

import android.content.Context
import android.net.Uri
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import expo.modules.kotlin.modules.Module
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

object UploadManager {
  private const val WORK_NAME_PREFIX = "recapd-upload-"
  private const val QUEUE_PREFS = "recapd-upload-queue"

  private var context: Context? = null
  private var module: Module? = null

  @Volatile var supabaseUrl: String = ""
  @Volatile var anonKey: String = ""
  @Volatile var bearerToken: String = ""
  @Volatile var refreshToken: String = ""
  @Volatile var bucket: String = "event-photos"
  @Volatile var maxConcurrentPhotos: Int = 2
  @Volatile var maxConcurrentVideos: Int = 1
  @Volatile var chunkBytes: Int = 1 * 1024 * 1024

  private val restored = mutableSetOf<String>()
  private val queue = ConcurrentHashMap<String, UploadJob>()

  private val refreshLock = Any()
  @Volatile private var refreshInProgress = false
  private val refreshClient by lazy {
    OkHttpClient.Builder()
      .callTimeout(30, TimeUnit.SECONDS)
      .build()
  }

  private fun initialize(ctx: Context) {
    if (context != null) return
    context = ctx.applicationContext
    queue.putAll(restoreJobs(queueFile()) {
      android.util.Log.e("recapd-uploader", "Quarantined unreadable queue: ${it.javaClass.simpleName}")
    })
    queue.values.filter { it.status == JobStatus.SYNCING }.forEach { restored.add(it.uploadId) }
  }

  @Synchronized fun attach(ctx: Context, mod: Module) {
    initialize(ctx)
    module = mod
  }

  @Synchronized fun startWorker(ctx: Context, data: Data, id: String): UploadJob? {
    initialize(ctx)
    if (bearerToken.isEmpty()) {
      supabaseUrl = data.getString("supabaseUrl").orEmpty()
      anonKey = data.getString("anonKey").orEmpty()
      bearerToken = data.getString("bearerToken").orEmpty()
      refreshToken = data.getString("refreshToken").orEmpty()
      bucket = data.getString("bucket") ?: bucket
      maxConcurrentPhotos = data.getInt("photos", maxConcurrentPhotos)
      maxConcurrentVideos = data.getInt("videos", maxConcurrentVideos)
      chunkBytes = data.getInt("chunkBytes", chunkBytes)
    }
    val job = queue[id] ?: return null
    if (job.metadata.isEmpty() || job.status == JobStatus.FAILED ||
        job.objectName != data.getString("objectName") || job.owner != subject(bearerToken)) return null
    restored.remove(id)
    job.status = JobStatus.SYNCING
    kick()
    return job
  }

  @Synchronized fun tokenFor(job: UploadJob): String {
    check(queue[job.uploadId] === job && subject(bearerToken) == job.owner)
    return bearerToken
  }

  private fun subject(token: String): String = runCatching {
    val bytes = android.util.Base64.decode(token.split('.')[1], android.util.Base64.URL_SAFE)
    JSONObject(String(bytes, Charsets.UTF_8)).getString("sub")
  }.getOrDefault("")

  @Synchronized fun configure(config: UploaderConfig) {
    val owner = subject(config.bearerToken)
    if (subject(bearerToken) != owner) refreshToken = ""
    for (job in queue.values) {
      if (job.owner != owner && job.status == JobStatus.SYNCING) job.status = JobStatus.QUEUED
    }
    supabaseUrl = config.supabaseUrl
    anonKey = config.anonKey
    bearerToken = config.bearerToken
    if (config.refreshToken.isNotEmpty()) {
      refreshToken = config.refreshToken
    }
    bucket = config.bucket
    maxConcurrentPhotos = maxOf(1, config.maxConcurrentPhotos)
    maxConcurrentVideos = maxOf(1, config.maxConcurrentVideos)
    chunkBytes = maxOf(256 * 1024, config.chunkBytes)
    kick()
  }

  @Synchronized fun enqueue(items: List<UploadItemInput>): List<String> {
    val ids = mutableListOf<String>()
    for (item in items) {
      val job = UploadJob.fromInput(item, subject(bearerToken))
      require(job.owner.isNotEmpty() && item.capturedAt.isNotEmpty())
      val old = queue[item.uploadId]
      if (old == null || old.metadata.isEmpty()) queue[item.uploadId] = job
      else require(old.owner == job.owner && old.objectName == job.objectName)
      ids.add(item.uploadId)
    }
    saveQueue()
    kick()
    return ids
  }

  @Synchronized fun cancel(uploadId: String) {
    context?.let {
      WorkManager.getInstance(it).cancelUniqueWork(WORK_NAME_PREFIX + uploadId)
    }
    queue.remove(uploadId)
    saveQueue()
    kick()
  }

  @Synchronized fun clearFailed() {
    val toRemove = queue.values.filter { it.status == JobStatus.FAILED && it.owner == subject(bearerToken) }.map { it.uploadId }
    toRemove.forEach { queue.remove(it) }
    saveQueue()
  }

  @Synchronized fun retry(uploadId: String) {
    val job = queue[uploadId] ?: return
    if (job.status != JobStatus.FAILED) return
    job.status = JobStatus.QUEUED
    job.lastError = null
    job.attemptCount = 1
    saveQueue()
    kick()
  }

  @Synchronized fun kick() {
    val owner = subject(bearerToken)
    if (owner.isEmpty()) return
    for (id in restored.toList()) {
      val job = queue[id]
      if (job != null && job.owner == owner && job.status == JobStatus.SYNCING) enqueueWork(job)
      restored.remove(id)
    }
    val waiting = availableJobs(queue.values, owner, maxConcurrentPhotos, maxConcurrentVideos)
    if (waiting.isEmpty()) return
    waiting.forEach { it.status = JobStatus.SYNCING }
    try {
      saveQueue()
      waiting.forEach { enqueueWork(it) }
    } catch (error: Exception) {
      waiting.forEach { it.status = JobStatus.QUEUED }
      throw error
    }
  }

  private fun enqueueWork(job: UploadJob) {
    val ctx = context ?: return
    val data = Data.Builder()
      .putString("uploadId", job.uploadId)
      .putString("objectName", job.objectName)
      .putString("contentType", job.contentType)
      .putString("mediaType", job.mediaType)
      .putString("eventId", job.eventId)
      .putString("userId", job.userId)
      .putString("fingerprint", job.fileFingerprint)
      .putString("assetIdentifier", job.assetIdentifier ?: "")
      .putString("fileUri", job.fileUri ?: "")
      .putString("supabaseUrl", supabaseUrl)
      .putString("anonKey", anonKey)
      .putString("bearerToken", bearerToken)
      .putString("refreshToken", refreshToken)
      .putString("bucket", bucket)
      .putInt("chunkBytes", chunkBytes)
      .putInt("photos", maxConcurrentPhotos)
      .putInt("videos", maxConcurrentVideos)
      .build()
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()
    val request = OneTimeWorkRequestBuilder<UploadWorker>()
      .setConstraints(constraints)
      .setInputData(data)
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.SECONDS)
      .addTag("recapd-upload")
      .build()
    WorkManager.getInstance(ctx).enqueueUniqueWork(
      WORK_NAME_PREFIX + job.uploadId,
      ExistingWorkPolicy.KEEP,
      request
    )
  }

  @Synchronized fun snapshot(): Map<String, Any> {
    val items = queue.values.filter { it.metadata.isNotEmpty() && it.owner == subject(bearerToken) }.map {
      mapOf(
        "uploadId" to it.uploadId,
        "status" to it.status.value,
        "objectName" to it.objectName,
        "mediaType" to it.mediaType,
        "eventId" to it.eventId,
        "userId" to it.userId,
        "bytesUploaded" to it.bytesUploaded,
        "totalBytes" to it.totalBytes,
        "lastError" to (it.lastError ?: ""),
        "attemptCount" to it.attemptCount
      )
    }
    return mapOf("items" to items)
  }

  @Synchronized fun emitProgress(uploadId: String, bytes: Long, total: Long) {
    queue[uploadId]?.also {
      it.bytesUploaded = bytes
      it.totalBytes = total
    }
    module?.sendEvent("onProgress", mapOf(
      "uploadId" to uploadId,
      "bytesUploaded" to bytes,
      "totalBytes" to total
    ))
  }

  @Synchronized fun emitCompleted(uploadId: String, objectName: String, thumbnailPath: String? = null) {
    val completed = queue.remove(uploadId) ?: return
    try {
      saveQueue()
    } catch (error: Exception) {
      queue[uploadId] = completed
      throw error
    }
    kick()
    module?.sendEvent("onItemCompleted", mapOf(
      "uploadId" to uploadId,
      "objectName" to objectName,
      "recorded" to true,
      "thumbnailPath" to (thumbnailPath ?: "")
    ))
    pingDrainIfEmpty()
  }

  @Synchronized fun emitFailed(uploadId: String, error: String) {
    val job = queue[uploadId] ?: return
    job.status = JobStatus.FAILED
    job.lastError = error
    saveQueue()
    kick()
    module?.sendEvent("onItemFailed", mapOf(
      "uploadId" to uploadId,
      "error" to error
    ))
    pingDrainIfEmpty()
  }

  private fun emitTokenRefreshed(accessToken: String, refreshToken: String, expiresIn: Int) {
    module?.sendEvent("onTokenRefreshed", mapOf(
      "accessToken" to accessToken,
      "refreshToken" to refreshToken,
      "expiresIn" to expiresIn
    ))
  }

  private fun pingDrainIfEmpty() {
    val active = queue.values.any { it.status == JobStatus.QUEUED || it.status == JobStatus.SYNCING }
    if (!active) {
      module?.sendEvent("onQueueDrained", mapOf<String, Any>())
    }
  }

  @Synchronized fun checkpoint(job: UploadJob, metadata: String, verified: Boolean) {
    tokenFor(job)
    job.metadata = metadata
    job.verified = verified
    saveQueue()
  }

  @Synchronized fun retrying(job: UploadJob, attempt: Int) {
    if (queue[job.uploadId] !== job) return
    job.attemptCount = attempt
    saveQueue()
  }

  fun isBearerStale(token: String): Boolean {
    val expiry = jwtExpiryMillis(token) ?: return true
    return expiry - System.currentTimeMillis() < 60_000
  }

  private fun jwtExpiryMillis(token: String): Long? {
    val segments = token.split(".")
    if (segments.size != 3) return null
    return try {
      var payload = segments[1].replace('-', '+').replace('_', '/')
      while (payload.length % 4 != 0) payload += "="
      val decoded = android.util.Base64.decode(payload, android.util.Base64.DEFAULT)
      val json = JSONObject(String(decoded, Charsets.UTF_8))
      if (!json.has("exp")) return null
      json.getLong("exp") * 1000L
    } catch (e: Exception) {
      null
    }
  }

  fun refreshAccessTokenIfStale(seenBearer: String): String? {
    synchronized(refreshLock) {
      while (refreshInProgress) {
        try {
          (refreshLock as Object).wait()
        } catch (e: InterruptedException) {
          Thread.currentThread().interrupt()
          return null
        }
      }
      val current = bearerToken
      if (current.isNotEmpty() && current != seenBearer) {
        return current
      }
      refreshInProgress = true
    }

    var result: String? = null
    try {
      result = performTokenRefresh()
    } finally {
      synchronized(refreshLock) {
        refreshInProgress = false
        (refreshLock as Object).notifyAll()
      }
    }
    return result
  }

  private fun performTokenRefresh(): String? {
    val base = supabaseUrl
    val key = anonKey
    val token = refreshToken
    if (base.isEmpty() || token.isEmpty()) return null
    return try {
      val url = "$base/auth/v1/token?grant_type=refresh_token"
      val payload = JSONObject().put("refresh_token", token).toString()
      val req = Request.Builder()
        .url(url)
        .post(payload.toRequestBody("application/json".toMediaTypeOrNull()))
        .header("apikey", key)
        .header("Content-Type", "application/json")
        .build()
      refreshClient.newCall(req).execute().use { resp ->
        if (!resp.isSuccessful) return null
        val bodyStr = resp.body?.string() ?: return null
        val json = JSONObject(bodyStr)
        val access = json.optString("access_token", "")
        if (access.isEmpty()) return null
        synchronized(this) {
          if (token != refreshToken || subject(access) != subject(bearerToken)) return null
          bearerToken = access
          refreshToken = json.optString("refresh_token", "").ifEmpty { token }
          emitTokenRefreshed(access, refreshToken, json.optInt("expires_in", 3600))
        }
        access
      }
    } catch (e: Exception) {
      null
    }
  }

  private fun queueFile(): File {
    val dir = File(context!!.filesDir, "recapd-upload-state")
    if (!dir.exists()) dir.mkdirs()
    return File(dir, "queue.json")
  }

  private fun saveQueue() = writeJobs(queueFile(), queue.values)
}

fun writeJobs(file: File, jobs: Collection<UploadJob>) {
  val temp = File(file.parentFile, file.name + ".tmp")
  val data = JSONArray()
  jobs.forEach { data.put(JSONObject(it.toMap())) }
  temp.outputStream().use {
    it.write(data.toString().toByteArray())
    it.fd.sync()
  }
  if (!temp.renameTo(file)) throw java.io.IOException("Cannot commit upload queue")
}

fun readJobs(file: File): Map<String, UploadJob> {
  if (!file.exists()) return emptyMap()
  val data = JSONArray(file.readText())
  return (0 until data.length()).map {
    requireNotNull(UploadJob.fromJson(data.getJSONObject(it)))
  }.associateBy { it.uploadId }.also { require(it.size == data.length()) }
}

fun restoreJobs(file: File, report: (Exception) -> Unit): Map<String, UploadJob> = try {
  readJobs(file)
} catch (error: Exception) {
  report(error)
  val quarantine = File(file.parentFile, file.name + ".corrupt")
  quarantine.delete()
  if (!file.renameTo(quarantine)) file.delete()
  emptyMap()
}

fun availableJobs(jobs: Collection<UploadJob>, owner: String, photos: Int, videos: Int): List<UploadJob> {
  val owned = jobs.filter { it.owner == owner && it.metadata.isNotEmpty() }
  return listOf(false, true).flatMap { video ->
    val group = owned.filter { (it.mediaType == "video") == video }
    val free = (if (video) videos else photos) - group.count { it.status == JobStatus.SYNCING }
    group.filter { it.status == JobStatus.QUEUED }.take(free.coerceAtLeast(0))
  }
}

enum class JobStatus(val value: String) {
  QUEUED("queued"),
  SYNCING("syncing"),
  COMPLETED("completed"),
  FAILED("failed");

  companion object {
    fun of(v: String?): JobStatus = values().firstOrNull { it.value == v } ?: QUEUED
  }
}

data class UploadJob(
  val uploadId: String,
  val assetIdentifier: String?,
  val fileUri: String?,
  val objectName: String,
  val contentType: String,
  val mediaType: String,
  val eventId: String,
  val userId: String,
  val fileFingerprint: String,
  val owner: String,
  var metadata: String,
  var verified: Boolean = false,
  var status: JobStatus = JobStatus.QUEUED,
  var bytesUploaded: Long = 0,
  var totalBytes: Long = 0,
  var lastError: String? = null,
  var attemptCount: Int = 0
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "uploadId" to uploadId,
    "assetIdentifier" to (assetIdentifier ?: ""),
    "fileUri" to (fileUri ?: ""),
    "objectName" to objectName,
    "contentType" to contentType,
    "mediaType" to mediaType,
    "eventId" to eventId,
    "userId" to userId,
    "fileFingerprint" to fileFingerprint,
    "owner" to owner,
    "metadata" to metadata,
    "verified" to verified,
    "status" to status.value,
    "bytesUploaded" to bytesUploaded,
    "totalBytes" to totalBytes,
    "lastError" to (lastError ?: ""),
    "attemptCount" to attemptCount
  )

  companion object {
    fun fromInput(input: UploadItemInput, owner: String) = UploadJob(
      uploadId = input.uploadId,
      assetIdentifier = input.assetIdentifier?.takeIf { it.isNotEmpty() },
      fileUri = input.fileUri?.takeIf { it.isNotEmpty() },
      objectName = input.objectName,
      contentType = input.contentType,
      mediaType = input.mediaType,
      eventId = input.eventId,
      userId = input.userId,
      fileFingerprint = input.fileFingerprint,
      owner = owner,
      metadata = JSONObject()
        .put("id", java.util.UUID.nameUUIDFromBytes("recapd:${input.uploadId}:${input.objectName}".toByteArray()).toString())
        .put("event_id", input.eventId)
        .put("uploaded_by_user_id", input.userId)
        .put("storage_path", input.objectName)
        .put("media_type", input.mediaType)
        .put("visibility", "shared")
        .put("captured_at", input.capturedAt)
        .put("width", input.width)
        .put("height", input.height)
        .put("duration_milliseconds", input.durationMs.takeIf { input.mediaType == "video" })
        .put("latitude", input.latitude)
        .put("longitude", input.longitude)
        .put("file_size_bytes", input.fileSizeBytes)
        .put("thumbnail_path", input.thumbnailPath)
        .toString()
    )

    fun fromJson(o: JSONObject): UploadJob? {
      val uploadId = o.optString("uploadId").takeIf { it.isNotEmpty() } ?: return null
      return UploadJob(
        uploadId = uploadId,
        assetIdentifier = o.optString("assetIdentifier").takeIf { it.isNotEmpty() },
        fileUri = o.optString("fileUri").takeIf { it.isNotEmpty() },
        objectName = o.optString("objectName"),
        contentType = o.optString("contentType"),
        mediaType = o.optString("mediaType", "photo"),
        eventId = o.optString("eventId"),
        userId = o.optString("userId"),
        fileFingerprint = o.optString("fileFingerprint"),
        owner = o.optString("owner"),
        metadata = o.optString("metadata"),
        verified = o.optBoolean("verified"),
        status = JobStatus.of(o.optString("status")),
        bytesUploaded = o.optLong("bytesUploaded"),
        totalBytes = o.optLong("totalBytes"),
        lastError = o.optString("lastError").takeIf { it.isNotEmpty() },
        attemptCount = o.optInt("attemptCount")
      )
    }
  }
}
