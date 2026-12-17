package com.zaimimran.recapd.uploader

import java.io.File
import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class UploadRecoveryTest {
  private fun job(index: Int) = UploadJob.fromInput(UploadItemInput().apply {
    uploadId = "upload$index"
    objectName = "album/profile/$index.jpg"
    eventId = "album"
    userId = "profile"
    mediaType = if (index % 2 == 0) "photo" else "video"
    durationMs = 900
    capturedAt = "2026-12-17T11:00:00Z"
  }, "owner")

  @Test fun restartAfterInterruptedWrite() {
    val folder = java.nio.file.Files.createTempDirectory("queue").toFile()
    try {
      val file = File(folder, "queue.json")
      val item = job(1).copy(verified = true, attemptCount = 2)
      writeJobs(file, listOf(item))
      File(folder, "queue.json.tmp").writeText("[{")
      val restored = readJobs(file).values.single()
      assertEquals(item, restored)
      val data = JSONObject(restored.metadata)
      assertEquals(JSONObject(job(1).metadata).getString("id"), data.getString("id"))
      assertEquals(900, data.getInt("duration_milliseconds"))
      assertEquals("profile", data.getString("uploaded_by_user_id"))
      file.writeText("[{")
      assertTrue(runCatching { readJobs(file) }.isFailure)
    } finally {
      folder.deleteRecursively()
    }
  }

  @Test fun quarantineUnreadableQueue() {
    val folder = java.nio.file.Files.createTempDirectory("queue").toFile()
    try {
      val file = File(folder, "queue.json")
      file.writeText("[{")
      var reported = 0
      assertTrue(restoreJobs(file) { reported++ }.isEmpty())
      assertEquals(1, reported)
      assertFalse(file.exists())
      assertEquals("[{", File(folder, "queue.json.corrupt").readText())
      writeJobs(file, listOf(job(2)))
      assertEquals(job(2), restoreJobs(file) { reported++ }.values.single())
      assertEquals(1, reported)
    } finally {
      folder.deleteRecursively()
    }
  }

  @Test fun refillEverySlot() {
    val queue = (1..24).map(::job).toMutableList()
    queue.add(job(25).copy(owner = "other"))
    var started = 0
    repeat(24) { step ->
      val newJobs = availableJobs(queue, "owner", 2, 1)
      started += newJobs.size
      newJobs.forEach { it.status = JobStatus.SYNCING }
      assertTrue(availableJobs(queue, "owner", 2, 1).isEmpty())
      val active = queue.filter { it.status == JobStatus.SYNCING }
      assertTrue(active.count { it.mediaType == "video" } <= 1)
      assertTrue(active.count { it.mediaType == "photo" } <= 2)
      val current = active.first()
      when (step % 3) {
        0 -> current.status = JobStatus.FAILED
        1 -> current.status = JobStatus.COMPLETED
        else -> queue.remove(current)
      }
    }
    assertEquals(24, started)
  }

  @Test fun retryBudget() {
    for (error in listOf(IOException(), UploadHttpError(503), UploadHttpError(429))) {
      assertTrue(shouldRetry(error, 0))
      assertFalse(shouldRetry(error, 4))
    }
    assertFalse(shouldRetry(UploadHttpError(403), 0))
  }

  @Test fun staleSessions() {
    for (status in listOf(404, 410)) {
      for (stored in listOf(false, true)) {
        var cached = true
        var attempts = 0
        resumeTransfer({ cached = false }, { stored }) {
          attempts++
          if (cached) throw UploadHttpError(status)
        }
        assertFalse(cached)
        assertEquals(if (stored) 1 else 2, attempts)
      }
    }
  }

  @Test fun storedSizeFromStorageInfo() {
    assertEquals(4321L, storedObjectSize("""{"id":"a","name":"x.jpg","size":4321,"content_type":"image/jpeg"}"""))
    assertEquals(4321L, storedObjectSize("""{"name":"x.jpg","size":4321,"metadata":{"k":"v"}}"""))
    assertEquals(77L, storedObjectSize("""{"name":"x.jpg","metadata":{"size":77}}"""))
    assertNull(storedObjectSize("""{"name":"x.jpg"}"""))
    assertNull(storedObjectSize("not json"))
  }
}
