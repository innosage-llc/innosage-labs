package co.innosage.recorderupload

import android.content.SharedPreferences
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.RandomAccessFile

// Keep a separate inode from the short-lived marker lock. Closing a second
// descriptor for the same inode can release POSIX locks held by this JVM.
// One module owns its channels until the request ends or the module dies.
internal class SpeakerTurns : AutoCloseable {
  companion object {
    private val active = mutableSetOf<String>()
  }
  private val owned = mutableMapOf<String, RandomAccessFile>()
  private var closed = false

  fun change(directory: File, digest: String, acquire: Boolean): Boolean = synchronized(active) {
    require(Regex("[0-9a-f]{64}").matches(digest))
    if (!acquire) return release(digest)
    if (closed || !active.add(digest)) return false
    var file: RandomAccessFile? = null
    try {
      file = RandomAccessFile(File(directory, "speaker-turn-$digest"), "rw")
      if (file.channel.tryLock() == null) return false
      owned[digest] = file
      return true
    } finally {
      if (digest !in owned) {
        active.remove(digest)
        file?.close()
      }
    }
  }

  private fun release(digest: String): Boolean {
    val file = owned.remove(digest) ?: return false
    try { file.close() } finally { active.remove(digest) }
    return true
  }

  override fun close() = synchronized(active) {
    closed = true
    owned.keys.toList().forEach { release(it) }
  }
}

// A ready file and one terminal marker. No keys, recording paths or content.
// Never infer an unused transfer from absence of an attempted marker alone.
internal class SpeakerDispatch(private val directory: File) {
  companion object {
    // expo-secure-store 58.0.2 ignores saveEncryptedItem's commit result.
    // Its default Android store uses key_v1- slots. A fresh non-secret
    // generation forces a synchronous write of the entire encrypted map,
    // even if the preceding Expo write reached only the in-memory cache.
    // No plaintext operation, receipt or key is copied into the checkpoint.
    @Synchronized
    fun checkpoint(prefs: SharedPreferences, keys: List<String>, sync: (Map<String, String>) -> Boolean): Boolean {
      require(keys.size in 1..3 && keys.all {
        it.startsWith("transcription.") || it.startsWith("pro.session.") || it.startsWith("pro.speaker-send.")
      })
      val slots = keys.map { "key_v1-$it" }.associateWith {
        prefs.getString(it, null)?.takeIf(String::isNotEmpty) ?: return false
      }
      val generation = java.util.UUID.randomUUID().toString()
      val stamp = "__recorder_speaker_checkpoint"
      val expected = slots + (stamp to generation)
      fun unchanged() = expected.all { (slot, value) -> prefs.getString(slot, null) == value }
      // Android can report commit success after a failed sync. Verify the
      // actual app-owned encrypted file and sync its directory as well.
      return prefs.edit().putString(stamp, generation).commit() && unchanged() &&
        sync(expected) && unchanged()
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

  private fun syncMarker(path: String, create: Boolean = true) {
    val parent = Os.open(directory.path, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK or
      OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
    try {
      val dir = Os.fstat(parent)
      check(OsConstants.S_ISDIR(dir.st_mode))
      val flags = if (create) OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL
        else OsConstants.O_RDONLY
      val fd = Os.open(path, flags or OsConstants.O_NONBLOCK or OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 384) // 0600
      try {
        val created = Os.fstat(fd)
        check(OsConstants.S_ISREG(created.st_mode) && created.st_nlink == 1L && created.st_size == 0L)
        Os.fsync(fd)
        Os.fsync(parent)
        val current = Os.lstat(directory.path)
        check(current.st_dev == dir.st_dev && current.st_ino == dir.st_ino)
        val saved = Os.lstat(path)
        check(saved.st_dev == created.st_dev && saved.st_ino == created.st_ino)
      } finally { Os.close(fd) }
    } finally { Os.close(parent) }
  }

  fun checkOrClaim(operationHash: String, action: String): Boolean = synchronized(SpeakerDispatch::class.java) {
    require(Regex("[0-9a-f]{64}").matches(operationHash))
    check(OsConstants.S_ISDIR(Os.lstat(directory.path).st_mode))
    val ready = File(directory, "speaker-ready-$operationHash").path
    val deciding = File(directory, "speaker-deciding-$operationHash").path
    val continued = File(directory, "speaker-continue-$operationHash").path
    // A definitive refusal retires setup in the very same durable write
    // that records its reason. An empty spent marker still means a possible
    // transfer. Conflicting terminal markers must never authorize either path.
    val terminal = mapOf(
      "claim" to File(directory, "speaker-spent-$operationHash").path,
      "deny-speaker" to File(directory, "speaker-denied-$operationHash").path,
      "deny-authorization" to File(directory, "speaker-unauthorized-$operationHash").path
    )
    fun clearExcept(own: String? = null) = terminal.values.none { it != own && present(it) }
    if (action == "begin") {
      if (!clearExcept()) return false
      syncMarker(ready)
    }
    if (!present(ready)) return false
    // Each bridge call creates a new instance. Serialize those in this JVM,
    // then lock the same immutable, app-private ready inode across processes.
    // Per-filename O_EXCL alone cannot arbitrate spent versus either refusal.
    RandomAccessFile(ready, "rw").use { file ->
      val lock = file.channel.tryLock() ?: return false
      try {
        if (!present(ready)) return false
        // Lock setup and claim *before* asking for the first decision.
        // If the process dies before it can record a refusal, an unused
        // encrypted permit (even in a different process) cannot reopen it.
        val pending = present(deciding)
        val released = present(continued)
        if (released && !pending) return false
        val decidingFirst = pending && !released
        if (action == "begin" || action == "check") return !decidingFirst && clearExcept()
        if (action == "decide") {
          if (pending || !clearExcept()) return false
          syncMarker(deciding)
          return true
        }
        if (action == "deciding") return decidingFirst && clearExcept()
        if (action == "continue") {
          if (!decidingFirst || !clearExcept()) return false
          syncMarker(continued)
          return true
        }
        if (action.startsWith("denied-") || action.startsWith("compatible-")) {
          val marker = terminal["deny-" + action.substringAfter('-')] ?: return false
          if (!clearExcept(marker)) return false
          val exists = present(marker)
          if (action.startsWith("compatible-")) {
            // Called only after checking an encrypted refusal. A pending
            // decision already blocks every competing claim. Seal a legacy
            // ready-only record before returning it as a refusal.
            if (!exists && !decidingFirst) syncMarker(marker)
            return clearExcept(marker)
          }
          if (!exists) return false
          syncMarker(marker, create = false)
          return clearExcept(marker)
        }
        val marker = terminal[action] ?: return false
        if (action == "claim" && decidingFirst) return false
        if (!clearExcept()) return false
        syncMarker(marker)
        return clearExcept(marker)
      } finally { lock.release() }
    }
  }
}
