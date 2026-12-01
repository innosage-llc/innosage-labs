package co.innosage.recordervoice

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class RecorderVoiceModule : Module() {
  private val extraction = Mutex()
  private val context get() = requireNotNull(appContext.reactContext)
  private fun vault(scope: String) = VoiceVault(context, scope)

  override fun definition() = ModuleDefinition {
    Name("RecorderVoice")
    OnCreate { ClipFingerprint.discardAbandonedTakes(context) }
    Constant("environment") { BuildConfig.VOICE_ENVIRONMENT }
    Constant("available") { true }
    AsyncFunction("takeDurationMillis") { uri: String -> ClipFingerprint.takeDurationMillis(context, uri) }
    AsyncFunction("profiles") { scope: String -> vault(scope).profiles() }
    AsyncFunction("enroll") Coroutine { scope: String, uri: String, name: String, consent: Boolean ->
      val label = name.trim()
      require(consent && label.isNotBlank() && label.length <= 100 && label.none(Char::isISOControl))
      val owner = vault(scope)
      withContext(Dispatchers.Default) {
        extraction.withLock {
          val embedding = ClipFingerprint.extract(context, uri)
          try { owner.register(label, embedding) } finally { embedding.fill(0f) }
        }
      }
    }
    AsyncFunction("addSample") Coroutine { scope: String, uri: String, id: String, consent: Boolean ->
      require(consent)
      val owner = vault(scope)
      withContext(Dispatchers.Default) {
        extraction.withLock {
          val sample = ClipFingerprint.extract(context, uri)
          try { owner.addSample(id, sample) } finally { sample.fill(0f) }
        }
      }
    }
    AsyncFunction("excerptAudio") Coroutine { uri: String, hash: String, start: Long, end: Long ->
      withContext(Dispatchers.Default) { ClipFingerprint.excerptAudio(context, uri, hash, start, end) }
    }
    AsyncFunction("addExcerpt") Coroutine { scope: String, uri: String, hash: String, start: Long, end: Long, id: String, consent: Boolean ->
      require(consent)
      val owner = vault(scope)
      withContext(Dispatchers.Default) {
        extraction.withLock {
          val sample = ClipFingerprint.excerptEmbedding(context, uri, hash, start, end)
          try { owner.addSample(id, sample) } finally { sample.fill(0f) }
        }
      }
    }
    AsyncFunction("createAndAssignExcerpt") Coroutine { scope: String, meeting: String, uri: String, hash: String,
        window: String, name: String, consent: Boolean ->
      require(consent)
      val owner = vault(scope)
      val row = org.json.JSONObject(window)
      val speaker = row.getString("speaker")
      withContext(Dispatchers.Default) {
        extraction.withLock {
          val sample = ClipFingerprint.excerptEmbedding(context, uri, hash, row.getLong("startMs"), row.getLong("endMs"))
          try { owner.registerAndAssign(meeting, speaker, name.trim(), sample) } finally { sample.fill(0f) }
        }
      }
    }
    AsyncFunction("beginLearning") { scope: String, meeting: String, speaker: String, id: String, consent: Boolean ->
      require(consent)
      vault(scope).beginLearning(meeting, speaker, id)
    }
    AsyncFunction("learnAssignment") Coroutine { scope: String, meeting: String, speaker: String, id: String, uri: String, hash: String, plan: String, token: String ->
      val rows = org.json.JSONArray(plan)
      require(rows.length() in 1..2)
      val ranges = (0 until rows.length()).map { i ->
        val w = rows.getJSONObject(i)
        require(w.getString("speaker") == speaker)
        ClipFingerprint.Window(speaker, w.getLong("startMs"), w.getLong("endMs"))
      }
      val owner = vault(scope)
      withContext(Dispatchers.Default) {
        extraction.withLock {
          val samples = mutableListOf<FloatArray>()
          try {
            if (ranges.zipWithNext().all { (a,b) -> a.endMs <= b.startMs }) {
              for (w in ranges) {
                try { samples.add(ClipFingerprint.excerptEmbedding(context, uri, hash, w.startMs, w.endMs)) }
                catch (_: ClipFingerprint.InsufficientSpeech) { continue }
              }
            }
          } catch (e: kotlinx.coroutines.CancellationException) { throw e }
          catch (_: Exception) { samples.forEach { it.fill(0f) }; samples.clear() }
          try { owner.finishLearning(meeting, speaker, id, token, samples) }
          finally { samples.forEach { it.fill(0f) } }
        }
      }
    }
    AsyncFunction("undoSamples") { scope: String, meeting: String, speaker: String, id: String, token: String ->
      vault(scope).undoSamples(meeting, speaker, id, token)
    }
    AsyncFunction("remove") { scope: String, id: String -> vault(scope).remove(id) }
    AsyncFunction("assignments") { scope: String, meeting: String -> vault(scope).assignments(meeting) }
    AsyncFunction("assign") { scope: String, meeting: String, speaker: String, id: String? -> vault(scope).assign(meeting, speaker, id) }
    AsyncFunction("match") Coroutine { scope: String, uri: String, hash: String, plan: String, ids: List<String>, minimumCosine: Double, minimumLead: Double ->
      require(minimumCosine in 0.0..1.0 && minimumLead in 0.0..1.0)
      val owner = vault(scope)
      val rows = org.json.JSONArray(plan)
      require(rows.length() in 1..16)
      val windows = (0 until rows.length()).map { index ->
        val row = rows.getJSONObject(index)
        ClipFingerprint.Window(row.getString("speaker"), row.getLong("startMs"), row.getLong("endMs"))
      }
      withContext(Dispatchers.Default) {
        extraction.withLock {
          val refs = owner.references(ids)
          try {
            val result = ClipFingerprint.match(context, uri, hash, windows, refs, minimumCosine, minimumLead)
            check(owner.profiles().map { it["id"] }.containsAll(ids))
            result
          } finally { refs.values.forEach { it.embedding.fill(0f) } }
        }
      }
    }
  }
}
