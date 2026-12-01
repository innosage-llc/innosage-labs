package co.innosage.recordervoice

import com.k2fsa.sherpa.onnx.SpeakerEmbeddingManager
import java.io.Closeable
import kotlin.math.sqrt

/** Cosine matching through the Android reference API. The engineering threshold requires handset evaluation. */
internal class LocalSpeakerScorer(private val references: Map<String, VoiceReference>) : Closeable {
  private val manager = SpeakerEmbeddingManager(192)
  init {
    try { for ((id, vector) in references) check(manager.add(id, vector.embedding)) }
    catch (error: Throwable) { manager.release(); throw error }
  }

  fun compare(sample: FloatArray, minimumCosine: Double, minimumLead: Double): String {
    require(sample.size == 192 && sample.all(Float::isFinite))
    // Match explicit enrollment evidence before comparing profile averages. Sharing an
    // exact sample across selected profiles is ambiguous and still needs human review.
    val key = VoiceVault.sampleKey(sample)
    val exact = references.filterValues { key in it.sampleKeys }.keys
    if (exact.size > 1) return "needs_review"
    exact.singleOrNull()?.let { return it }
    val best = manager.search(sample, minimumCosine.toFloat())
    val ranking = references.mapValues { (_, stored) ->
      val reference = stored.embedding
      var dot = 0.0; var a = 0.0; var b = 0.0
      for (i in sample.indices) {
        dot += sample[i].toDouble() * reference[i]
        a += sample[i].toDouble() * sample[i]
        b += reference[i].toDouble() * reference[i]
      }
      (dot / sqrt(a * b)).coerceIn(-1.0, 1.0)
    }
    if (best.isEmpty() || !references.containsKey(best)) {
      return org.json.JSONObject().put("outcome", "unknown").put("scores", org.json.JSONObject(ranking)).toString()
    }
    val scores = ranking.values.sortedDescending()
    if (scores.size > 1 && scores[0] - scores[1] < minimumLead) return "needs_review"
    return best
  }

  override fun close() = manager.release()
}
