package co.innosage.recorderupload

import android.content.SharedPreferences
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest

// After the one-way native claim, retain the two Expo ciphertexts required
// to read the result independently of later rewrites of the preference map.
// Never archive the profile, send permit, recording name or plaintext.
internal class SpeakerArchive(private val root: File) {
  private fun digest(value: String) =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

  private val predecessors = mutableMapOf<String, String>()

  @Synchronized
  fun checkpoint(keys: List<String>, expected: Map<String, String>, purpose: String): Boolean {
    if (purpose == "verify") return true
    check(keys.size == 3 && keys[0].startsWith("transcription."))
    val recording = keys[0].removePrefix("transcription.")
    val id = keys[2].removePrefix("pro.session.$recording.")
    check(id != keys[2] && id.isNotEmpty() && keys[1] == "pro.speaker-send.$recording.$id")
    val session = expected.getValue("key_v1-" + keys[2])
    val address = digest(keys[2])
    if (purpose == "rotation") {
      predecessors[address] = digest(session)
      return true
    }
    check(purpose == "publish")
    val previous = predecessors.remove(address) ?: return false
    val spent = Os.lstat(File(root, "speaker-spent-" + digest(id)).path)
    check(OsConstants.S_ISREG(spent.st_mode) && spent.st_nlink == 1L && spent.st_size == 0L)
    return locked(keys[0]) { target, parent ->
      // The durable successor pointer may have survived a crash before
      // retirement of the prior archive. Only a different session AND a
      // different, already checked primary can supersede it. Preserve the
      // prior file until atomic rename. Never overwrite the same session.
      if (exists(target)) DataInputStream(target.inputStream()).use { data ->
        if (data.readUTF() == address) return@locked false
        data.readUTF()
        if (data.readUTF() == expected.getValue("key_v1-" + keys[0])) return@locked false
      }
      val temp = File(target.path + ".pending")
      check(temp.createNewFile())
      try {
        FileOutputStream(temp).use { out ->
          val data = DataOutputStream(out)
          data.writeUTF(address)
          data.writeUTF(previous)
          data.writeUTF(expected.getValue("key_v1-" + keys[0]))
          data.writeUTF(session)
          data.flush()
          out.fd.sync()
        }
        Os.rename(temp.path, target.path)
        Os.fsync(parent)
        true
      } finally { temp.delete() }
    }
  }

  private fun exists(file: File): Boolean = try {
    val st = Os.lstat(file.path)
    check(OsConstants.S_ISREG(st.st_mode) && st.st_nlink == 1L && st.st_size in 1L..150000L)
    true
  } catch (e: ErrnoException) {
    if (e.errno != OsConstants.ENOENT) throw e
    false
  }

  private fun locked(pointer: String, action: (File, java.io.FileDescriptor) -> Boolean): Boolean =
    synchronized(SpeakerArchive::class.java) {
      require(pointer.startsWith("transcription."))
      RandomAccessFile(File(root, "speaker-archive.lock"), "rw").use { lock ->
        lock.channel.lock().use {
          val parent = Os.open(root.path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
          try {
            val target = File(root, "speaker-control-" + digest(pointer))
            // A process may have died before rename. The archive lock
            // excludes a live writer. Discard only this recording's temp.
            val temp = File(target.path + ".pending")
            val found = try {
              Os.lstat(temp.path)
              true
            } catch (e: ErrnoException) {
              if (e.errno != OsConstants.ENOENT) throw e
              false
            }
            if (found) {
              check(temp.delete())
              Os.fsync(parent)
            }
            action(target, parent)
          }
          finally { Os.close(parent) }
        }
      }
    }

  // Recovery can replace a missing ciphertext or the exact pre-rotation
  // control. A different operation, terminal marker or unknown receipt wins.
  fun access(prefs: SharedPreferences, pointer: String, receipt: String, forget: Boolean): Boolean =
    locked(pointer) { target, parent ->
      if (!exists(target)) return@locked false
      if (forget && receipt.isEmpty()) {
        check(target.delete())
        Os.fsync(parent)
        return@locked true
      }
      DataInputStream(target.inputStream()).use { data ->
        val address = data.readUTF()
        if (receipt.isNotEmpty() && digest(receipt) != address) return@locked false
        if (forget) {
          check(target.delete())
          Os.fsync(parent)
          return@locked true
        }
        val previous = data.readUTF()
        val primary = data.readUTF()
        val control = data.readUTF()
        check(data.read() == -1 && primary.isNotEmpty() && control.isNotEmpty())
        val slot = "key_v1-$pointer"
        val current = prefs.getString(slot, null)
        if (current != null && current != primary) return@locked false
        if (receipt.isEmpty()) {
          if (current == null) check(prefs.edit().putString(slot, primary).commit())
          return@locked true
        }
        val key = "key_v1-$receipt"
        if (current != primary || prefs.contains("$key.confirmed-cleanup") || prefs.contains("$key.confirmed-stop"))
          return@locked false
        val saved = prefs.getString(key, null)
        if (saved == null || digest(saved) == previous)
          check(prefs.edit().putString(key, control).commit())
        true
      }
    }
}
