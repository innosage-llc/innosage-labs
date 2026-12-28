package co.innosage.recorderupload

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File

// Two empty, app-private files per request. No keys, recording paths or content.
// Never infer an unused transfer from absence of an attempted marker alone.
internal class SpeakerDispatch(private val directory: File) {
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
    val fd = Os.open(path, OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or
      OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 384) // 0600
    try { Os.fsync(fd) } finally { Os.close(fd) }
    val parent = Os.open(directory.path, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK or
      OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
    try {
      check(OsConstants.S_ISDIR(Os.fstat(parent).st_mode))
      Os.fsync(parent)
    } finally { Os.close(parent) }
  }

  fun checkOrClaim(operationHash: String, action: String): Boolean {
    require(Regex("[0-9a-f]{64}").matches(operationHash))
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
