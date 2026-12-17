package com.zaimimran.recapd.uploader

import android.content.Context
import android.net.Uri
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import java.io.File
import java.io.InputStream
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

class UploadWorker(
  appContext: Context,
  workerParams: WorkerParameters
) : CoroutineWorker(appContext, workerParams) {

  private val client by lazy {
    OkHttpClient.Builder()
      .callTimeout(90, java.util.concurrent.TimeUnit.SECONDS)
      .readTimeout(90, java.util.concurrent.TimeUnit.SECONDS)
      .writeTimeout(90, java.util.concurrent.TimeUnit.SECONDS)
      .build()
  }

  override suspend fun doWork(): Result {
    val id = inputData.getString("uploadId") ?: return Result.failure()
    val job = UploadManager.startWorker(applicationContext, inputData, id) ?: return Result.failure()
    return try {
      val token = UploadManager.tokenFor(job)
      try {
        upload(job, token)
      } catch (error: UploadHttpError) {
        if (error.code != 401 && !(error.code in listOf(400, 403) && UploadManager.isBearerStale(token))) throw error
        UploadManager.refreshAccessTokenIfStale(token) ?: throw error
        upload(job, UploadManager.tokenFor(job))
      }
      Result.success()
    } catch (error: Exception) {
      if (error is java.util.concurrent.CancellationException) throw error
      if (isStopped) return Result.failure()
      if (shouldRetry(error, runAttemptCount)) {
        UploadManager.retrying(job, runAttemptCount + 1)
        Result.retry()
      } else {
        UploadManager.emitFailed(id, if (error is UploadHttpError) "HTTP ${error.code}" else error.javaClass.simpleName)
        Result.failure()
      }
    }
  }

  private fun upload(job: UploadJob, bearerToken: String) {
    val supabaseUrl = inputData.getString("supabaseUrl") ?: error("Missing URL")
    val anonKey = inputData.getString("anonKey") ?: error("Missing key")
    val bucket = inputData.getString("bucket") ?: "event-photos"
    val meta = org.json.JSONObject(job.metadata)
    if (!job.verified) {
      val staged = stageSource(job.uploadId, job.assetIdentifier.orEmpty(), job.fileUri.orEmpty(), job.objectName)
      try {
        val size = staged.length()
        require(size > 0)
        meta.put("file_size_bytes", size)
        val prefs = applicationContext.getSharedPreferences("recapd-tus", Context.MODE_PRIVATE)
        val key = "tus.${job.fileFingerprint}"
        fun exists() = verifyExists(supabaseUrl, anonKey, bearerToken, bucket, job.objectName, size)
        if (runAttemptCount == 0 && !prefs.contains(key) && job.attemptCount == 0 || !exists()) {
          resumeTransfer(
            evict = { prefs.edit().remove(key).commit() },
            exists = ::exists
          ) {
            val url = ensureTusUpload(supabaseUrl, anonKey, bearerToken, bucket, job.objectName,
              job.contentType, size, job.fileFingerprint)
            transfer(job, staged, url, anonKey, bearerToken)
          }
          if (!exists()) throw java.io.IOException("Storage verification pending")
        }
        if (!meta.has("thumbnail_path")) {
          meta.put("thumbnail_path", generateAndUploadThumbnail(supabaseUrl, anonKey, bearerToken,
            job.objectName, staged, job.contentType))
        }
        UploadManager.checkpoint(job, meta.toString(), true)
        prefs.edit().remove(key).apply()
      } finally {
        staged.delete()
      }
    }
    if (isStopped) throw java.util.concurrent.CancellationException()
    UploadManager.tokenFor(job)
    val request = Request.Builder()
      .url("$supabaseUrl/rest/v1/media_items?on_conflict=id")
      .header("Authorization", "Bearer $bearerToken")
      .header("apikey", anonKey)
      .header("Prefer", "resolution=ignore-duplicates,return=minimal")
      .post(job.metadata.toRequestBody("application/json".toMediaTypeOrNull()))
      .build()
    client.newCall(request).execute().use {
      if (!it.isSuccessful) throw UploadHttpError(it.code)
    }
    UploadManager.emitCompleted(job.uploadId, job.objectName, meta.optString("thumbnail_path"))
  }

  private fun transfer(job: UploadJob, staged: File, url: String, anonKey: String, token: String) {
    val total = staged.length()
    var offset = fetchOffset(url, anonKey, token)
    require(offset in 0..total)
    staged.inputStream().use { stream ->
      stream.channel.position(offset)
      val buf = ByteArray(inputData.getInt("chunkBytes", 1024 * 1024))
      while (offset < total) {
        if (isStopped) throw java.util.concurrent.CancellationException()
        UploadManager.tokenFor(job)
        val read = stream.read(buf, 0, minOf(buf.size.toLong(), total - offset).toInt())
        if (read <= 0) throw java.io.EOFException()
        val request = Request.Builder()
          .url(url)
          .patch(buf.toRequestBody("application/offset+octet-stream".toMediaTypeOrNull(), 0, read))
          .header("Tus-Resumable", "1.0.0")
          .header("Upload-Offset", offset.toString())
          .header("Authorization", "Bearer $token")
          .header("apikey", anonKey)
          .build()
        client.newCall(request).execute().use {
          if (!it.isSuccessful) throw UploadHttpError(it.code)
          if (it.header("Upload-Offset")?.toLongOrNull() != offset + read) throw java.io.IOException("Offset mismatch")
        }
        offset += read
        UploadManager.emitProgress(job.uploadId, offset, total)
      }
    }
  }

  private fun thumbnailObjectName(objectName: String): String {
    val base = objectName.substringBeforeLast('.', objectName)
    return "${base}_thumb.jpg"
  }

  private fun generateAndUploadThumbnail(
    supabaseUrl: String,
    anonKey: String,
    bearerToken: String,
    objectName: String,
    staged: File,
    contentType: String
  ): String? {
    return try {
      val isVideo = contentType.startsWith("video/")
      val jpeg = (if (isVideo) videoFrameJpeg(staged, 512, 60) else downsampledJpeg(staged, 512, 60))
        ?: return null
      val path = thumbnailObjectName(objectName)
      val url = "$supabaseUrl/storage/v1/object/thumbnails/" +
        java.net.URLEncoder.encode(path, "UTF-8").replace("+", "%20")
      val body = jpeg.toRequestBody("image/jpeg".toMediaTypeOrNull())
      val req = Request.Builder()
        .url(url)
        .post(body)
        .header("Authorization", "Bearer $bearerToken")
        .header("apikey", anonKey)
        .header("Content-Type", "image/jpeg")
        .header("Cache-Control", "3600")
        .build()
      client.newCall(req).execute().use { resp ->
        if (resp.code == 409 || resp.isSuccessful) path else null
      }
    } catch (e: Exception) {
      android.util.Log.w("recapd-uploader", "thumbnail best-effort failed: ${e.message}")
      null
    }
  }

  private fun videoFrameJpeg(file: File, maxPixelSize: Int, quality: Int): ByteArray? {
    val retriever = android.media.MediaMetadataRetriever()
    return try {
      retriever.setDataSource(file.absolutePath)
      val srcW = retriever
        .extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
        ?.toIntOrNull() ?: maxPixelSize
      val srcH = retriever
        .extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
        ?.toIntOrNull() ?: maxPixelSize
      val largest = maxOf(srcW, srcH, 1)
      val scale = minOf(1.0, maxPixelSize.toDouble() / largest)
      val dstW = maxOf(1, (srcW * scale).toInt())
      val dstH = maxOf(1, (srcH * scale).toInt())
      val frame = retriever.getScaledFrameAtTime(
        100_000L,
        android.media.MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
        dstW,
        dstH
      ) ?: retriever.frameAtTime ?: return null
      try {
        java.io.ByteArrayOutputStream().use { out ->
          frame.compress(android.graphics.Bitmap.CompressFormat.JPEG, quality, out)
          out.toByteArray()
        }
      } finally {
        frame.recycle()
      }
    } catch (e: Exception) {
      android.util.Log.w("recapd-uploader", "video thumbnail failed: ${e.message}")
      null
    } finally {
      try {
        retriever.release()
      } catch (_: Exception) {}
    }
  }

  private fun downsampledJpeg(file: File, maxPixelSize: Int, quality: Int): ByteArray? {
    val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
    android.graphics.BitmapFactory.decodeFile(file.absolutePath, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    val largest = maxOf(bounds.outWidth, bounds.outHeight)
    while (largest / sample > maxPixelSize) {
      sample *= 2
    }
    val decodeOptions = android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }
    val bitmap = android.graphics.BitmapFactory.decodeFile(file.absolutePath, decodeOptions)
      ?: return null
    return try {
      java.io.ByteArrayOutputStream().use { out ->
        bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, quality, out)
        out.toByteArray()
      }
    } finally {
      bitmap.recycle()
    }
  }

  private fun stageSource(uploadId: String, assetIdentifier: String, fileUri: String, objectName: String): File {
    val cacheDir = File(applicationContext.cacheDir, "recapd-upload-stage")
    if (!cacheDir.exists()) cacheDir.mkdirs()
    val ext = objectName.substringAfterLast('.', "bin").lowercase()
    val out = File(cacheDir, "$uploadId.$ext")
    val resolver = applicationContext.contentResolver
    val stream: InputStream = when {
      assetIdentifier.startsWith("content://") -> resolver.openInputStream(Uri.parse(assetIdentifier))
        ?: throw RuntimeException("cannot open assetIdentifier $assetIdentifier")
      fileUri.startsWith("content://") -> resolver.openInputStream(Uri.parse(fileUri))
        ?: throw RuntimeException("cannot open content URI $fileUri")
      fileUri.startsWith("file://") -> File(fileUri.removePrefix("file://")).inputStream()
      fileUri.isNotEmpty() -> File(fileUri).inputStream()
      else -> throw RuntimeException("no source")
    }
    stream.use { src ->
      out.outputStream().use { dst ->
        src.copyTo(dst)
      }
    }
    return out
  }

  private fun ensureTusUpload(
    supabaseUrl: String,
    anonKey: String,
    bearerToken: String,
    bucket: String,
    objectName: String,
    contentType: String,
    totalBytes: Long,
    fingerprint: String
  ): String {
    val prefs = applicationContext.getSharedPreferences("recapd-tus", Context.MODE_PRIVATE)
    val cached = prefs.getString("tus.$fingerprint", null)
    if (cached != null) return cached

    val createUrl = "$supabaseUrl/storage/v1/upload/resumable"
    val metadata = listOf(
      "bucketName ${b64(bucket)}",
      "objectName ${b64(objectName)}",
      "contentType ${b64(contentType)}",
      "cacheControl ${b64("3600")}"
    ).joinToString(",")
    val req = Request.Builder()
      .url(createUrl)
      .post(ByteArray(0).toRequestBody(null))
      .header("Tus-Resumable", "1.0.0")
      .header("Upload-Length", totalBytes.toString())
      .header("Upload-Metadata", metadata)
      .header("Authorization", "Bearer $bearerToken")
      .header("apikey", anonKey)
      .build()
    val resp = client.newCall(req).execute()
    resp.use {
      if (resp.code != 201) throw UploadHttpError(resp.code)
      val loc = resp.header("Location") ?: throw RuntimeException("missing Location")
      val url = if (loc.startsWith("http")) loc else "$supabaseUrl$loc"
      prefs.edit().putString("tus.$fingerprint", url).apply()
      return url
    }
  }

  private fun fetchOffset(tusUrl: String, anonKey: String, bearerToken: String): Long {
    val req = Request.Builder()
      .url(tusUrl)
      .head()
      .header("Tus-Resumable", "1.0.0")
      .header("Authorization", "Bearer $bearerToken")
      .header("apikey", anonKey)
      .build()
    val resp = client.newCall(req).execute()
    resp.use {
      if (!resp.isSuccessful) throw UploadHttpError(resp.code)
      return resp.header("Upload-Offset")?.toLongOrNull() ?: throw RuntimeException("no Upload-Offset")
    }
  }

  private fun verifyExists(
    supabaseUrl: String,
    anonKey: String,
    bearerToken: String,
    bucket: String,
    objectName: String,
    size: Long
  ): Boolean {
    val encodedPath = objectName.split("/").joinToString("/") {
      java.net.URLEncoder.encode(it, "UTF-8").replace("+", "%20")
    }
    val url = "$supabaseUrl/storage/v1/object/info/$bucket/$encodedPath"
    val req = Request.Builder()
      .url(url)
      .get()
      .header("Authorization", "Bearer $bearerToken")
      .header("apikey", anonKey)
      .build()
    client.newCall(req).execute().use { resp ->
      if (resp.code == 404) return false
      if (resp.code == 400 && resp.peekBody(4096).string().contains("404")) return false
      if (!resp.isSuccessful) throw UploadHttpError(resp.code)
      require(storedObjectSize(resp.body?.string().orEmpty()) == size)
      return true
    }
  }

  private fun b64(s: String) = android.util.Base64.encodeToString(
    s.toByteArray(Charsets.UTF_8),
    android.util.Base64.NO_WRAP
  )
}

class UploadHttpError(val code: Int) : Exception()

fun storedObjectSize(body: String): Long? {
  val info = runCatching { org.json.JSONObject(body) }.getOrNull() ?: return null
  val holder = if (info.has("size")) info else info.optJSONObject("metadata") ?: return null
  return if (holder.has("size")) holder.optLong("size", -1).takeIf { it >= 0 } else null
}

fun shouldRetry(error: Exception, attempts: Int): Boolean = attempts < 4 && when (error) {
  is UploadHttpError -> error.code in listOf(408, 409, 429) || error.code in 500..599
  is java.io.FileNotFoundException -> false
  is java.io.IOException -> true
  else -> false
}

fun resumeTransfer(evict: () -> Unit, exists: () -> Boolean, transfer: () -> Unit) {
  try {
    transfer()
  } catch (error: UploadHttpError) {
    if (error.code != 404 && error.code != 410) throw error
    evict()
    if (!exists()) transfer()
  }
}
