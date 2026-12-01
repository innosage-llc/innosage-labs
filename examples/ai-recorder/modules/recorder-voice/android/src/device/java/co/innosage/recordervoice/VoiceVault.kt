package co.innosage.recordervoice

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import kotlin.math.sqrt
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class VoiceReference(val embedding: FloatArray, val sampleKeys: Set<String>)

/** Account-local encrypted state. The persistent IDs and names never enter a match request. */
internal class VoiceVault(context: Context, identity: String) {
  private val scope = identity.substringAfter(':')
  private val realm = when (identity.substringBefore(':')) {
    "staging" -> "stage"
    "production" -> { require(BuildConfig.VOICE_ENVIRONMENT == "production"); "production" }
    else -> error("Unknown voice profile environment")
  }
  init { require(scope.matches(Regex("[a-f0-9]{64}"))) }
  private val path = File(context.noBackupFilesDir, "voice-${realm}-v1-" + scope)
  private val file = AtomicFile(path)
  private val alias = "recorder.voice.${realm}.v1." + scope

  private fun key(create: Boolean): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(alias, null) as? SecretKey)?.let { return it }
    check(create) { "The local profile key is unavailable." }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
    return generator.generateKey()
  }

  private fun read(): JSONObject {
    if (!path.exists() && !File(path.path + ".bak").exists()) return JSONObject()
      .put("profiles", JSONObject()).put("meetings", JSONObject())
    val bytes = file.readFully()
    require(bytes.size > 28)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
    cipher.updateAAD(alias.toByteArray())
    return JSONObject(String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8))
  }

  private fun write(data: JSONObject) {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key(true))
    check(cipher.iv.size == 12)
    cipher.updateAAD(alias.toByteArray())
    val encrypted = cipher.doFinal(data.toString().toByteArray(Charsets.UTF_8))
    val output = file.startWrite()
    try {
      output.write(cipher.iv)
      output.write(encrypted)
      file.finishWrite(output)
    } catch (e: Throwable) {
      file.failWrite(output)
      throw e
    }
  }

  fun profiles(): List<Map<String, Any>> = synchronized(lock) {
    val profiles = read().getJSONObject("profiles")
    profiles.keys().asSequence().map { id -> mapOf("id" to id, "name" to profiles.getJSONObject(id).getString("name"), "learningConsent" to profiles.getJSONObject(id).optBoolean("learningConsent")) }.toList()
  }

  fun register(name: String, values: FloatArray) = synchronized(lock) {
    val data = read()
    insertProfile(data, name, values)
    write(data)
  }

  fun registerAndAssign(meeting: String, speaker: String, name: String, values: FloatArray): String = synchronized(lock) {
    val data = read()
    val id = insertProfile(data, name, values)
    setAssignment(data, meeting, speaker, id)
    // A cold reopen must see both the new profile and its meeting label together.
    write(data)
    id
  }

  private fun insertProfile(data: JSONObject, name: String, values: FloatArray): String {
    val profiles = data.getJSONObject("profiles")
    require(profiles.length() < 64 && name.isNotBlank() && name.length <= 100 && name.none(Char::isISOControl))
    require(profiles.keys().asSequence().none { profiles.getJSONObject(it).getString("name").equals(name, ignoreCase = true) }) {
      "Choose a distinct profile name."
    }
    val id = UUID.randomUUID().toString()
    profiles.put(id, JSONObject().put("name", name)
      .put("model", MODEL).put("embedding", encode(values)))
    return id
  }

  private fun decode(encoded: String): FloatArray {
    val bytes = Base64.decode(encoded, Base64.NO_WRAP)
    require(bytes.size == 192 * 4)
    val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    return FloatArray(192) { buffer.float }.also { bytes.fill(0) }
  }

  private fun unit(values: FloatArray): FloatArray {
    val norm = sqrt(values.sumOf { it.toDouble() * it })
    require(norm.isFinite() && norm > 0.0)
    return FloatArray(values.size) { (values[it] / norm).toFloat() }
  }

  fun addSample(id: String, values: FloatArray): Boolean = synchronized(lock) {
    val data = read()
    val profile = data.getJSONObject("profiles").getJSONObject(id)
    check(profile.getString("model") == MODEL)
    val original = profile.getString("embedding")
    // Legacy single-sample profiles contain the raw CAM++ vector. After first addition,
    // embedding holds the mean of unit vectors. Its magnitude matters for the next update.
    val keys = if (profile.has("sampleKeys")) profile.getJSONObject("sampleKeys") else null
    val known = keys ?: JSONObject().put(sampleKey(original), true)
    val key = sampleKey(values)
    if (known.has(key)) return@synchronized false
    val count = known.length()
    require(count > 0)
    val previous = if (keys == null) unit(decode(original)) else decode(original)
    val next = unit(values)
    val mean = FloatArray(192) { i -> ((count.toDouble() * previous[i] + next[i]) / (count + 1.0)).toFloat() }
    profile.put("embedding", encode(mean)).put("sampleKeys", known.put(key, true))
    write(data)
    true
  }

  fun remove(id: String): Unit = synchronized(lock) {
    val data = read()
    val profiles = data.getJSONObject("profiles")
    profiles.remove(id)
    val meetings = data.getJSONObject("meetings")
    for (meeting in meetings.keys().asSequence().toList()) {
      val labels = meetings.getJSONObject(meeting)
      labels.keys().asSequence().filter { labels.getString(it) == id }.toList().forEach { labels.remove(it) }
      if (labels.length() == 0) meetings.remove(meeting)
    }
    if (profiles.length() == 0) {
      // Destroy the encryption key for the final profile as well as the file.
      file.delete()
      check(!path.exists() && !File(path.path + ".bak").exists())
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      store.deleteEntry(alias)
    } else write(data)
  }

  fun assignments(meeting: String): Map<String, String> = synchronized(lock) {
    require(meeting.matches(Regex("[a-f0-9]{64}")))
    val labels = read().getJSONObject("meetings").optJSONObject(meeting)
    labels?.keys()?.asSequence()?.associateWith { labels.getString(it) } ?: emptyMap()
  }

  fun assign(meeting: String, speaker: String, id: String?) = synchronized(lock) {
    val data = read()
    setAssignment(data, meeting, speaker, id)
    write(data)
  }

  private fun setAssignment(data: JSONObject, meeting: String, speaker: String, id: String?) {
    require(meeting.matches(Regex("[a-f0-9]{64}")) && speaker.matches(Regex("SPEAKER_0[1-8]")))
    val meetings = data.getJSONObject("meetings")
    val labels = meetings.optJSONObject(meeting) ?: JSONObject()
    val prior = data.getJSONObject("profiles").optJSONObject(labels.optString(speaker))
    prior?.optJSONObject("learningRequests")?.remove("$meeting:$speaker")
    if (labels.optString(speaker) != id) prior?.optJSONObject("corrections")?.remove("$meeting:$speaker")
    if (id == null) labels.remove(speaker) else {
      require(data.getJSONObject("profiles").has(id))
      labels.put(speaker, id)
    }
    if (labels.length() == 0) meetings.remove(meeting) else meetings.put(meeting, labels)
  }

  /** Only the native on-device matcher sees these decrypted reference vectors. */
  fun references(ids: List<String>): Map<String, VoiceReference> = synchronized(lock) {
    require(ids.isNotEmpty() && ids.size <= 64 && ids.distinct().size == ids.size)
    val profiles = read().getJSONObject("profiles")
    ids.associateWith { id ->
      val profile = profiles.getJSONObject(id)
      check(profile.getString("model") == MODEL)
      reference(profile)
    }
  }

  // Manual enrollment is the durable baseline. Correction vectors remain independently
  // removable and never require reversing a rounded profile average.
  private fun reference(profile: JSONObject): VoiceReference {
    val baseline = profile.getString("embedding")
    val keys = profile.optJSONObject("sampleKeys")?.keys()?.asSequence()?.toMutableSet()
      ?: mutableSetOf(sampleKey(baseline))
    val vectors = profile.optJSONObject("corrections") ?: return VoiceReference(decode(baseline), keys)
    val baseCount = keys.size
    val mean = if (profile.has("sampleKeys")) decode(baseline) else unit(decode(baseline))
    val sum = DoubleArray(mean.size) { mean[it].toDouble() * baseCount }
    for (source in vectors.keys()) {
      val samples = vectors.getJSONArray(source)
      for (i in 0 until samples.length()) {
        val encoded = samples.getString(i)
        if (!keys.add(sampleKey(encoded))) continue
        val normalized = unit(decode(encoded))
        for (j in sum.indices) sum[j] += normalized[j].toDouble()
      }
    }
    return VoiceReference(FloatArray(sum.size) { (sum[it] / keys.size).toFloat() }, keys)
  }

  fun beginLearning(meeting: String, speaker: String, id: String): String = synchronized(lock) {
    val data = read()
    setAssignment(data, meeting, speaker, id)
    val profile = data.getJSONObject("profiles").getJSONObject(id)
    val requests = profile.optJSONObject("learningRequests") ?: JSONObject()
    val token = UUID.randomUUID().toString()
    requests.put("$meeting:$speaker", token)
    profile.put("learningRequests", requests).put("learningConsent", true)
    write(data)
    token
  }

  fun finishLearning(meeting: String, speaker: String, id: String, token: String, samples: List<FloatArray>): Int = synchronized(lock) {
    val data = read()
    val profile = data.getJSONObject("profiles").optJSONObject(id) ?: return@synchronized 0
    val source = "$meeting:$speaker"
    val requests = profile.optJSONObject("learningRequests") ?: return@synchronized 0
    if (requests.optString(source) != token) return@synchronized 0
    val known = reference(profile).sampleKeys.toMutableSet()
    val corrections = profile.optJSONObject("corrections") ?: JSONObject()
    val values = corrections.optJSONArray(source) ?: org.json.JSONArray()
    var added = 0
    for (sample in samples) {
      if (sample.size != 192 || sample.any { !it.isFinite() } || sample.all { it == 0f }) continue
      val encoded = encode(sample)
      if (known.add(sampleKey(encoded))) { values.put(encoded); added++ }
    }
    if (added > 0) profile.put("corrections", corrections.put(source, values))
    requests.put(source, "$token:$added")
    write(data)
    added
  }

  fun undoSamples(meeting: String, speaker: String, id: String, token: String): Int = synchronized(lock) {
    val data = read()
    val profile = data.getJSONObject("profiles").getJSONObject(id)
    val source = "$meeting:$speaker"
    val requests = profile.optJSONObject("learningRequests") ?: error("No learning action to undo")
    val receipt = requests.optString(source).split(':')
    require(receipt.size == 2 && receipt[0] == token)
    val count = receipt[1].toInt()
    if (count > 0) {
      val values = profile.getJSONObject("corrections").getJSONArray(source)
      require(values.length() >= count)
      repeat(count) { values.remove(values.length()-1) }
    }
    requests.remove(source)
    write(data)
    count
  }

  companion object {
    private fun encode(values: FloatArray): String {
      require(values.size == 192 && values.all(Float::isFinite) && values.any { it != 0f })
      val bytes = ByteBuffer.allocate(192 * 4).order(ByteOrder.LITTLE_ENDIAN)
      values.forEach(bytes::putFloat)
      return Base64.encodeToString(bytes.array(), Base64.NO_WRAP)
    }

    private fun sampleKey(encoded: String): String = Base64.encodeToString(
      MessageDigest.getInstance("SHA-256").digest(encoded.toByteArray(Charsets.US_ASCII)), Base64.NO_WRAP)

    fun sampleKey(values: FloatArray): String = sampleKey(encode(values))

    private val lock = Any()
    const val MODEL = "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25"
  }
}
