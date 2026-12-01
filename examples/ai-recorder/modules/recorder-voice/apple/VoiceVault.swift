#if RECORDER_CAMPLUS
import CryptoKit
import Foundation
import Security

struct VoiceProfile: Codable {
  let name: String
  let model: String
  var mean: [Float]
  var learningRequests: [String:String]?
  var learningConsent: Bool?
  var corrections: [String:[[Float]]]?
  var samples: Set<Data>

  static func unit(_ vec: [Float]) throws -> [Float] {
    let norm = sqrt(vec.reduce(0.0) { $0 + Double($1) * Double($1) })
    try checkVoice(vec.count == 192 && norm.isFinite && norm > 0)
    return vec.map { Float(Double($0) / norm) }
  }
  static func key(_ vec: [Float]) -> Data {
    vec.withUnsafeBytes { Data(SHA256.hash(data: Data($0))) }
  }
  init(name: String, sample: [Float]) throws {
    self.name = name
    model = VoiceAudio.modelHash
    mean = try Self.unit(sample)
    samples = [Self.key(sample)]
  }
  mutating func add(_ sample: [Float]) throws -> Bool {
    try checkVoice(model == VoiceAudio.modelHash)
    let normalized = try Self.unit(sample), count = Double(samples.count)
    guard samples.insert(Self.key(sample)).inserted else { return false }
    mean = zip(mean,normalized).map { Float((Double($0.0) * count + Double($0.1)) / (count + 1)) }
    return true
  }
}

struct VoiceState: Codable {
  var profiles: [String:VoiceProfile] = [:]
  var labels: [String:[String:String]] = [:]

  mutating func register(_ name: String, sample: [Float]) throws -> String {
    let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
    try checkVoice(!label.isEmpty && label.utf16.count <= 100 && label.rangeOfCharacter(from: .controlCharacters) == nil &&
      profiles.count < 64 && !profiles.values.contains { $0.name.caseInsensitiveCompare(label) == .orderedSame })
    let id = UUID().uuidString.lowercased()
    profiles[id] = try VoiceProfile(name: label, sample: sample)
    return id
  }
  mutating func assign(_ meeting: String, _ speaker: String, _ id: String?) throws {
    try checkVoice(conforms(meeting,digestPattern) && conforms(speaker,#"^SPEAKER_0[1-8]$"#))
    if let id { try checkVoice(profiles[id] != nil) }
    if let prior = labels[meeting]?[speaker] {
      profiles[prior]?.learningRequests?.removeValue(forKey: meeting + ":" + speaker)
      if prior != id { profiles[prior]?.corrections?.removeValue(forKey: meeting + ":" + speaker) }
    }
    labels[meeting,default: [:]][speaker] = id
    if labels[meeting]?.isEmpty == true { labels.removeValue(forKey: meeting) }
  }
  mutating func beginLearning(_ meeting: String, _ speaker: String, _ id: String) throws -> String {
    try assign(meeting,speaker,id)
    let token = UUID().uuidString, source = meeting + ":" + speaker
    profiles[id]?.learningConsent = true
    var requests = profiles[id]?.learningRequests ?? [:]
    requests[source] = token
    profiles[id]?.learningRequests = requests
    return token
  }
  mutating func finishLearning(_ meeting: String, _ speaker: String, _ id: String, _ token: String, _ samples: [[Float]]) throws -> Int {
    let source = meeting + ":" + speaker
    guard var profile = profiles[id], profile.learningRequests?[source] == token else { return 0 }
    var known = try references([id])[0].1.samples
    var corrections = profile.corrections ?? [:]
    var added = 0
    for sample in samples {
      guard (try? VoiceProfile.unit(sample)) != nil, known.insert(VoiceProfile.key(sample)).inserted else { continue }
      corrections[source, default: []].append(sample)
      added += 1
    }
    profile.corrections = corrections
    profile.learningRequests?[source] = token + ":" + String(added)
    profiles[id] = profile
    return added
  }
  mutating func undoSamples(_ meeting: String, _ speaker: String, _ id: String, _ token: String) throws -> Int {
    let source = meeting + ":" + speaker
    guard var profile = profiles[id], let receipt = profile.learningRequests?[source]?.split(separator:":"),
          receipt.count == 2, receipt[0] == token, let count = Int(receipt[1]),
          count >= 0, count <= (profile.corrections?[source]?.count ?? 0) else { throw VoiceError.invalid }
    if count > 0 { profile.corrections?[source]?.removeLast(count) }
    profile.learningRequests?.removeValue(forKey: source)
    profiles[id] = profile
    return count
  }
  mutating func remove(_ id: String) {
    profiles.removeValue(forKey: id)
    for key in Array(labels.keys) {
      labels[key] = labels[key]?.filter { $0.value != id }
      if labels[key]?.isEmpty == true { labels.removeValue(forKey: key) }
    }
  }
  func references(_ ids: [String]) throws -> [(String,VoiceProfile)] {
    try checkVoice((1...64).contains(ids.count) && Set(ids).count == ids.count)
    return try ids.map { id in
      guard var profile = profiles[id], profile.model == VoiceAudio.modelHash else { throw VoiceError.invalid }
      if let corrections = profile.corrections {
        for source in corrections.keys.sorted() {
          for vector in corrections[source] ?? [] { _ = try profile.add(vector) }
        }
      }
      return (id,profile)
    }
  }
  static func compare(_ sample: [Float], _ refs: [(String,VoiceProfile)], minimumCosine: Double, minimumLead: Double) throws -> String {
    let key = VoiceProfile.key(sample)
    let exact = refs.filter { $0.1.samples.contains(key) }
    if exact.count > 1 { return "needs_review" }
    if let winner = exact.first { return winner.0 }
    let query = try VoiceProfile.unit(sample)
    let ranking = try refs.map { id, p -> (String,Double) in
      let normalized = try VoiceProfile.unit(p.mean)
      let score = zip(query,normalized).reduce(0.0) { $0 + Double($1.0) * Double($1.1) }
      return (id,score)
    }.sorted { $0.1 > $1.1 }
    guard let best = ranking.first, best.1 >= minimumCosine else {
      let scores = Dictionary(uniqueKeysWithValues: ranking.map { ($0.0, min(1, max(-1, $0.1))) })
      let data = try JSONSerialization.data(withJSONObject: ["outcome": "unknown", "scores": scores])
      return String(decoding: data, as: UTF8.self)
    }
    return ranking.count > 1 && best.1 - ranking[1].1 < minimumLead ? "needs_review" : best.0
  }
}

// One serialized read/modify/write per operation. The local key cannot sync or migrate.
struct VoiceVault {
  let file: URL
  let identity: [String:Any]
  init(_ scope: String, _ environment: String) throws {
    try checkVoice(conforms(scope,digestPattern) && ["staging","production"].contains(environment))
    let fm = FileManager.default
    var directory = fm.urls(for: .applicationSupportDirectory,in: .userDomainMask)[0].appendingPathComponent("RecorderVoice")
    try fm.createDirectory(at: directory,withIntermediateDirectories: true)
    var flags = URLResourceValues(); flags.isExcludedFromBackup = true; try directory.setResourceValues(flags)
    let account = environment + "-" + scope
    file = directory.appendingPathComponent(account)
    identity = [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:"co.innosage.labs.airecorder.voice.v1",
                kSecAttrAccount as String:account,kSecAttrSynchronizable as String:false]
  }
  private func key(create: Bool) throws -> SymmetricKey {
    var query = identity, item: CFTypeRef?
    query[kSecReturnData as String] = true
    let status = SecItemCopyMatching(query as CFDictionary,&item)
    if status == errSecSuccess, let data = item as? Data, data.count == 32 { return SymmetricKey(data: data) }
    guard status == errSecItemNotFound, create else { throw VoiceError.unavailable }
    let key = SymmetricKey(size: .bits256)
    var entry = identity
    entry[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    entry[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
    guard SecItemAdd(entry as CFDictionary,nil) == errSecSuccess else { throw VoiceError.unavailable }
    return key
  }
  func read() throws -> VoiceState {
    let data: Data
    do { data = try Data(contentsOf: file) }
    catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError { return VoiceState() }
    let clear = try AES.GCM.open(AES.GCM.SealedBox(combined: data),using: key(create: false))
    return try JSONDecoder().decode(VoiceState.self,from: clear)
  }
  func update<T>(_ apply: (inout VoiceState) throws -> T) throws -> T {
    var state = try read()
    let result = try apply(&state)
    if state.profiles.isEmpty {
      if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
      let status = SecItemDelete(identity as CFDictionary)
      try checkVoice(status == errSecSuccess || status == errSecItemNotFound)
    } else {
      let box = try AES.GCM.seal(JSONEncoder().encode(state),using: key(create: true))
      guard let data = box.combined else { throw VoiceError.unavailable }
      try data.write(to: file,options: [.atomic,.completeFileProtection])
    }
    return result
  }
}
#endif
