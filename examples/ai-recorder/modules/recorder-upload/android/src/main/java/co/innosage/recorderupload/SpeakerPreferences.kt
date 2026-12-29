package co.innosage.recorderupload

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Xml
import java.io.File
import java.io.FileInputStream
import org.xmlpull.v1.XmlPullParser

// Expo SecureStore's pinned Android implementation uses this app-private
// preference file. Verify only the expected ciphertext slots and generation.
// Never copy plaintext or report file contents in bridge errors.
internal fun syncSpeakerPreferences(directory: File, expected: Map<String, String>): Boolean {
  val file = File(directory, "SecureStore.xml")
  fun backupPresent(): Boolean = try {
    Os.lstat(file.path + ".bak")
    true
  } catch (e: ErrnoException) {
    if (e.errno != OsConstants.ENOENT) throw e
    false
  }

  val parent = Os.open(directory.path, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK or
    OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
  try {
    val dir = Os.fstat(parent)
    if (!OsConstants.S_ISDIR(dir.st_mode) || backupPresent()) return false
    val before = Os.lstat(file.path)
    if (!OsConstants.S_ISREG(before.st_mode) || before.st_nlink != 1L || before.st_size <= 0L) return false
    FileInputStream(file).use { input ->
      val actual = Os.fstat(input.fd)
      if (actual.st_ino != before.st_ino || actual.st_dev != before.st_dev) return false
      val parser = Xml.newPullParser()
      parser.setInput(input, "UTF-8")
      val missing = expected.keys.toMutableSet()
      while (parser.next() != XmlPullParser.END_DOCUMENT) {
        if (parser.eventType != XmlPullParser.START_TAG || parser.name != "string") continue
        val key = parser.getAttributeValue(null, "name") ?: continue
        if (key in expected && (!missing.remove(key) || parser.nextText() != expected[key])) return false
      }
      if (missing.isNotEmpty()) return false
      Os.fsync(input.fd)
      Os.fsync(parent)
      val saved = Os.lstat(file.path)
      val current = Os.lstat(directory.path)
      return saved.st_dev == actual.st_dev && saved.st_ino == actual.st_ino &&
        saved.st_size == actual.st_size && saved.st_nlink == 1L &&
        current.st_dev == dir.st_dev && current.st_ino == dir.st_ino && !backupPresent()
    }
  } catch (_: Exception) {
    return false
  } finally { Os.close(parent) }
}
