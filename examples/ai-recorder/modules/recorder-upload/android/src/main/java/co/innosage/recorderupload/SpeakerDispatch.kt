package co.innosage.recorderupload

import android.content.SharedPreferences
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File

// Two empty, app-private files per request. No keys, recording paths or content.
// Never infer an unused transfer from absence of an attempted marker alone.
internal class SpeakerDispatch(private val directory: File) {
  companion object {
    // expo-secure-store 58.0.2 ignores saveEncryptedItem's commit result.
    // Its default Android store uses key_v1- slots. A fresh non-secret
    // generation forces a synchronous write of the entire encrypted map,
    // even if the preceding Expo write reached only the in-memory cache.
    // No plaintext operation, receipt or key is copied into the checkpoint.
    @Synchronized
    fun checkpoint(prefs: SharedPreferences, keys: List<String>): Boolean {
      require(keys.size in 1..3 && keys.all {
        it.startsWith("transcription.") || it.startsWith("pro.session.") || it.startsWith("pro.speaker-send.")
      })
      val slots = keys.map { "key_v1-$it" }.associateWith { prefs.getString(it, null) }
      if (slots.values.any { it.isNullOrEmpty() }) return false
      val generation = java.util.UUID.randomUUID().toString()
      return prefs.edit().putString("__recorder_speaker_checkpoint", generation).commit() &&
        slots.all { (slot, value) -> prefs.getString(slot, null) == value }
    }
  }

  private fun present(path: String): Boolean {
    try {
      val st = Os.lstat(path)
      check(OsConstants.S_ISREG(st.st_mode) && st.st_nlink == 1L && st.st_size == 0L)
      return true
    } catch (error: ErrnoException) {
      if (error.errno == OsConstants.ENOENT) return false
      throw error
    }
  }

  private fun createOnce(path: String) {
    val parent = Os.open(directory.path, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK or
      OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
    try {
      val dir = Os.fstat(parent)
      check(OsConstants.S_ISDIR(dir.st_mode))
      val fd = Os.open(path, OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or
        OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 384) // 0600
      try {
        Os.fsync(fd)
        Os.fsync(parent)
        val current = Os.lstat(directory.path)
        check(current.st_dev == dir.st_dev && current.st_ino == dir.st_ino)
        val created = Os.fstat(fd)
        val saved = Os.lstat(path)
        check(saved.st_dev == created.st_dev && saved.st_ino == created.st_ino)
      } finally { Os.close(fd) }
    } finally { Os.close(parent) }
  }

  fun checkOrClaim(operationHash: String, action: String): Boolean {
    require(Regex("[0-9a-f]{64}").matches(operationHash))
    check(OsConstants.S_ISDIR(Os.lstat(directory.path).st_mode))
    val ready = File(directory, "speaker-ready-$operationHash").path
    val spent = File(directory, "speaker-spent-$operationHash").path
    if (present(spent)) return false
    if (action == "begin") createOnce(ready)
    if (!present(ready)) return false
    return when (action) {
      "begin", "check" -> !present(spent)
      "claim" -> {
        // Only the exclusive creator may dispatch, and only after both syncs.
        createOnce(spent)
        true
      }
      else -> false
    }
  }
}
