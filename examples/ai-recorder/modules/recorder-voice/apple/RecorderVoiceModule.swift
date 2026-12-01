import ExpoModulesCore
import AVFoundation

public final class RecorderVoiceModule: Module {
  #if RECORDER_CAMPLUS
  private let queue = DispatchQueue(label: "co.innosage.recorder.voice", qos: .userInitiated)
  private var environment: String { Bundle.main.object(forInfoDictionaryKey: "RecorderVoiceEnvironment") as? String ?? "" }
  private func vault(_ identity: String) throws -> VoiceVault {
    let parts = identity.components(separatedBy: ":")
    try checkVoice(parts.count == 2 && (parts[0] == "staging" || parts[0] == environment))
    return try VoiceVault(parts[1], parts[0])
  }
  private func sample(_ uri: String, _ consent: Bool) throws -> [Float] {
    try checkVoice(consent)
    return try VoiceExtractor().extract(AVAudioFile(forReading: VoiceAudio.source(uri,allowTake: true)))
  }
  private func span(_ start: Int, _ end: Int) -> VoiceWindow { VoiceWindow(speaker: "SPEAKER_01",startMs: start,endMs: end) }
  #endif
  public func definition() -> ModuleDefinition {
    Name("RecorderVoice")
    #if RECORDER_CAMPLUS
    Constant("available") { ["production","staging"].contains(self.environment) }
    Constant("environment") { self.environment }
    OnCreate { VoiceAudio.clean() }
    AsyncFunction("takeDurationMillis") { (uri: String) -> Double in
      let url = try VoiceAudio.source(uri,allowTake: true)
      try checkVoice(conforms(url.lastPathComponent,VoiceAudio.takePattern))
      let file = try AVAudioFile(forReading: url)
      return Double(file.length) * 1000 / file.processingFormat.sampleRate
    }.runOnQueue(queue)
    AsyncFunction("profiles") { (scope: String) in
      try self.vault(scope).read().profiles.map { ["id":$0.key,"name":$0.value.name,"learningConsent":$0.value.learningConsent == true] as [String:Any] }
    }.runOnQueue(queue)
    AsyncFunction("enroll") { (scope: String, uri: String, name: String, consent: Bool) in
      let sample = try self.sample(uri,consent)
      _ = try self.vault(scope).update { try $0.register(name,sample: sample) }
    }.runOnQueue(queue)
    AsyncFunction("addSample") { (scope: String, uri: String, id: String, consent: Bool) -> Bool in
      let sample = try self.sample(uri,consent)
      return try self.vault(scope).update {
        guard let added = try $0.profiles[id]?.add(sample) else { throw VoiceError.invalid }
        return added
      }
    }.runOnQueue(queue)
    AsyncFunction("excerptAudio") { (uri: String, hash: String, start: Int, end: Int) in
      try VoiceAudio.preview(VoiceAudio.verified(uri,hash),self.span(start,end))
    }.runOnQueue(queue)
    AsyncFunction("addExcerpt") { (scope: String, uri: String, hash: String, start: Int, end: Int, id: String, consent: Bool) -> Bool in
      try checkVoice(consent)
      let sample = try VoiceExtractor().extract(VoiceAudio.verified(uri,hash),self.span(start,end))
      return try self.vault(scope).update {
        guard let added = try $0.profiles[id]?.add(sample) else { throw VoiceError.invalid }
        return added
      }
    }.runOnQueue(queue)
    AsyncFunction("createAndAssignExcerpt") { (scope: String, meeting: String, uri: String, hash: String, row: String, name: String, consent: Bool) -> String in
      try checkVoice(consent)
      let window = try JSONDecoder().decode(VoiceWindow.self,from: Data(row.utf8))
      let sample = try VoiceExtractor().extract(VoiceAudio.verified(uri,hash),window)
      return try self.vault(scope).update { state in
        let id = try state.register(name,sample: sample)
        try state.assign(meeting,window.speaker,id)
        return id
      }
    }.runOnQueue(queue)
    AsyncFunction("assignments") { (scope: String, meeting: String) -> [String:String] in
      try checkVoice(conforms(meeting,digestPattern))
      return try self.vault(scope).read().labels[meeting] ?? [:]
    }.runOnQueue(queue)
    AsyncFunction("assign") { (scope: String, meeting: String, speaker: String, id: String?) in
      try self.vault(scope).update { try $0.assign(meeting,speaker,id) }
    }.runOnQueue(queue)
    AsyncFunction("beginLearning") { (scope: String, meeting: String, speaker: String, id: String, consent: Bool) -> String in
      try checkVoice(consent)
      return try self.vault(scope).update { try $0.beginLearning(meeting,speaker,id) }
    }.runOnQueue(queue)
    AsyncFunction("learnAssignment") { (scope: String, meeting: String, speaker: String, id: String, uri: String, hash: String, plan: String, token: String) -> Int in
      let rows = try JSONDecoder().decode([VoiceWindow].self,from: Data(plan.utf8))
      try checkVoice((1...2).contains(rows.count))
      try checkVoice(rows.allSatisfy { $0.speaker == speaker })
      let vault = try self.vault(scope)
      var samples: [[Float]] = []
      do {
        let file = try VoiceAudio.verified(uri,hash), extractor = try VoiceExtractor()
        var priorEnd = 0
        for row in rows {
          try row.validate()
          try checkVoice(row.startMs >= priorEnd)
          priorEnd = row.endMs
          do { samples.append(try extractor.extract(file,row)) }
          catch VoiceError.insufficient { continue }
        }
      } catch { samples.removeAll() }
      return try vault.update { try $0.finishLearning(meeting,speaker,id,token,samples) }
    }.runOnQueue(queue)
    AsyncFunction("undoSamples") { (scope: String, meeting: String, speaker: String, id: String, token: String) -> Int in
      try self.vault(scope).update { try $0.undoSamples(meeting,speaker,id,token) }
    }.runOnQueue(queue)
    AsyncFunction("remove") { (scope: String, id: String) in try self.vault(scope).update { $0.remove(id) } }.runOnQueue(queue)
    AsyncFunction("match") { (scope: String, uri: String, hash: String, plan: String, ids: [String], minimumCosine: Double, minimumLead: Double) -> [String] in
      try checkVoice((0...1).contains(minimumCosine) && (0...1).contains(minimumLead))
      let rows = try JSONDecoder().decode([VoiceWindow].self,from: Data(plan.utf8))
      try checkVoice((1...16).contains(rows.count) && Dictionary(grouping: rows,by: { $0.speaker }).values.allSatisfy { $0.count <= 2 })
      var end = 0
      for row in rows { try row.validate(); try checkVoice(row.startMs >= end); end = row.endMs }
      let refs = try self.vault(scope).read().references(ids)
      let file = try VoiceAudio.verified(uri,hash), extractor = try VoiceExtractor()
      return try rows.map { row in
        do { return try VoiceState.compare(extractor.extract(file,row),refs,minimumCosine: minimumCosine,minimumLead: minimumLead) }
        catch VoiceError.insufficient { return "insufficient" }
      }
    }.runOnQueue(queue)
    #else
    Constant("available") { false }
    #endif
  }
}
