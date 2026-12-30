import Foundation

enum Failure: Error, LocalizedError {
    case insufficientFrames, missingBudget, clock, lostInvite
    case unsafe, expired, unavailable, blocked, missing, tooMany, empty, storage, pin, disconnected
    case http(Int)
    var ambiguousHostedResponse: Bool {
        switch self {
        case .http(503), .disconnected: true
        default: false
        }
    }
    func description(hosted: Bool) -> String {
        if hosted {
            switch self {
            case .http(401), .http(410): return "This invitation or connection is no longer valid. Ask the beta operator for help."
            case .disconnected: return "Check your internet connection. Your saved choices stay on this iPhone."
            case .http(429): return "New AI work is paused. Check the service later. Your saved choices remain available."
            case .missingBudget: return "The InnoSage service couldn’t be confirmed. Check AI Service before continuing. You can still share saved choices or cancel."
            case .http(403): return "InnoSage couldn’t confirm your review permission. Check AI Service before continuing."
            default: break
            }
        }
        return localizedDescription
    }
    var errorDescription: String? {
        switch self {
        case .lostInvite: "Couldn’t safely save the accepted invite. Ask the beta operator to revoke the lost connection and issue a new invite. No automatic retry."
        case .insufficientFrames: "The requested frames repeat or fall outside this clip. Cancel the review to stop and keep any verified picks."
        case .clock: "The code time doesn’t match this iPhone. Check Date & Time on both devices, then try again."
        case .missingBudget: "Update Photo Curator on your Mac to confirm permissions and limits. You can still share saved choices or cancel."
        case .unsafe: "The server or request didn’t match this review. No more media will be sent."
        case .expired: "This code has expired. Ask your server for a new one."
        case .unavailable: "This media isn’t available locally. Open it in Photos and try again."
        case .blocked: "Photos access changed. Check Settings before continuing."
        case .missing: "An item is missing. Restore access in Photos, then check again."
        case .tooMany: "Choose fewer dates. A review can include up to 128 items across 31 days."
        case .empty: "No visible photos or videos on those dates. Check access or choose other dates."
        case .storage: "Couldn’t read or save the private library. Unlock the phone and try again."
        case .pin: "Couldn’t verify the server certificate. Check your server and pairing code."
        case .disconnected: "Check that your Mac is awake and on the same Wi-Fi. Allow Local Network in Settings, then refresh. Saved picks stay on this phone."
        case .http(401): "Access was revoked or the code was used. Pair again with a new code."
        case .http(410): "This code has expired on your Mac. Get a new code to pair."
        case .http(403): "The Mac couldn’t confirm your review permission. Refresh the limits and check that both devices are up to date."
        case .http(404): "The server can’t find this review. Check the server or remove the local record."
        case .http(409): "This review changed. Refresh to see the latest choices."
        case .http(413), .http(422): "The server couldn’t use this preview. Check the source in Photos."
        case .http(429): "The Mac reached a review or budget limit. If another review is running, refresh when it finishes. Otherwise check usage on the Mac."
        case .http(503): "The server is temporarily unavailable. The last request may have reached it. Check its status before trying again."
        case .http: "The server couldn’t finish the request. Refresh before retrying."
        }
    }
}

enum Wire {
    /// JSONDecoder otherwise ignores extra fields, including fields in nested requests.
    static func decode<T: Codable>(_ type: T.Type, _ data: Data) throws -> T {
        let value = try JSONDecoder().decode(type, from: data)
        let received = try JSONSerialization.jsonObject(with: data)
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
        guard sameFields(received, encoded) else { throw Failure.unsafe }
        return value
    }

    private static func sameFields(_ input: Any, _ expected: Any) -> Bool {
        if var input = input as? [String: Any], let expected = expected as? [String: Any] {
            if input["crop"] is NSNull && expected["timesMs"] != nil { input.removeValue(forKey: "crop") }
            return input.count == expected.count && input.allSatisfy { k, v in
                expected[k].map { sameFields(v, $0) } ?? false
            }
        }
        if let input = input as? [Any], let expected = expected as? [Any] {
            return input.count == expected.count && zip(input, expected).allSatisfy(sameFields)
        }
        return true
    }

    static func base64URL43(_ value: String) -> Bool {
        value.utf8.count == 43 && opaque(value, limit: 43) && !value.contains(".")
    }

    static func ownKey(_ value: String) -> Bool {
        guard value.hasPrefix("sk-") else { return false }
        let body = String(value.dropFirst(3))
        return body.utf8.count >= 8 && opaque(body, limit: 512) && !body.contains(".")
    }

    static func opaque(_ s: String, limit: Int = 128) -> Bool {
        !s.isEmpty && s.utf8.count <= limit &&
            s.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) ||
                (97...122).contains($0) || [45, 95, 46].contains($0) }
    }
}

enum Mode: String, Codable {
    case fixture, live
    var provider: String { self == .fixture ? "Offline replay" : "OpenAI" }
}

struct Endpoint: Codable, Equatable {
    let origin, pin: String
    let mode: Mode

    static let reviewedHostedOrigin = "https://photo-curator-staging.innosage.co:8443"
    static var hostedOrigin: String? {
        let value = Bundle.main.object(forInfoDictionaryKey: "PhotoCuratorHostedOrigin") as? String
        return value == reviewedHostedOrigin ? value : nil
    }
    var hosted: Bool { pin.isEmpty }
    var destination: String { hosted ? "InnoSage private beta" : "your Mac" }

    static func inviteCode(_ input: String) throws -> String {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let code: String
        if value.hasPrefix("https://") {
            guard value.hasPrefix(reviewedHostedOrigin + "/invite?"),
                  let parts = URLComponents(string: value), parts.scheme == "https",
                  parts.host == "photo-curator-staging.innosage.co", parts.port == 8443,
                  parts.user == nil, parts.password == nil, parts.fragment == nil,
                  parts.percentEncodedPath == "/invite", parts.queryItems?.count == 1,
                  parts.queryItems?.first?.name == "code", let found = parts.queryItems?.first?.value
            else { throw Failure.unsafe }
            code = found
        } else { code = value }
        guard Wire.base64URL43(code) else { throw Failure.unsafe }
        return code
    }

    private static func privateAddress(_ host: String) -> Bool {
        #if targetEnvironment(simulator)
        if host == "127.0.0.1" { return true }
        #endif
        let octets = host.split(separator: ".", omittingEmptySubsequences: false).compactMap { UInt8($0) }
        guard octets.count == 4, octets.map(String.init).joined(separator: ".") == host else { return false }
        return octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1])) ||
            (octets[0] == 192 && octets[1] == 168)
    }

    func checkedURL() throws -> URL {
        if hosted {
            guard mode == .live, origin == Self.hostedOrigin, let url = URL(string: origin) else { throw Failure.unsafe }
            return url
        }
        guard origin.utf8.count <= 275,
              let url = URL(string: origin, encodingInvalidCharacters: false),
              url.scheme == "https", let host = url.host, let port = url.port, (1...65535).contains(port),
              origin == "https://\(host):\(port)", !host.isEmpty,
              Self.privateAddress(host),
              pin.utf8.count == 64, pin.allSatisfy({ $0.isHexDigit && !$0.isUppercase }) else {
            throw Failure.unsafe
        }
        return url
    }
}

struct Scan: Codable {
    let v: Int
    var origin, pin: String
    let challenge: String
    let expires: Int
    let mode: Mode
    var provider: String
    var endpoint: Endpoint { Endpoint(origin: origin, pin: pin, mode: mode) }

    func check(now: Int = Int(Date().timeIntervalSince1970)) throws {
        // Filter implausible codes locally, allowing 90 seconds of clock
        // difference. The Mac alone enforces the exact five-minute deadline.
        guard expires > now - 90 else { throw Failure.expired }
        guard expires <= now + 300 + 90 else { throw Failure.clock }
        guard v == 1, provider == mode.provider, Wire.opaque(challenge, limit: 256),
              challenge.count >= 16, !pin.isEmpty else { throw Failure.unsafe }
        _ = try endpoint.checkedURL()
    }
}

enum Funding: String, Codable {
    case trial, owner, byok, disabled
    var label: String {
        switch self {
        case .trial: "InnoSage covers the AI review"
        case .owner: "Server owner’s OpenAI project"
        case .byok: "Your own OpenAI project"
        case .disabled: "AI disabled"
        }
    }
}
struct ServiceStatus: Codable, Equatable {
    let funding: Funding
    let ready, supportsBYOK: Bool
    let provider: String
    func validate(hosted: Bool) throws {
        guard provider == "OpenAI", !(funding == .disabled && ready) else { throw Failure.unsafe }
        if hosted {
            // Internal beta has one funding source. Never accept a legacy
            // hosted BYOK-capable status, including a nominally ready trial.
            guard !supportsBYOK, funding == .trial || funding == .disabled else { throw Failure.unsafe }
        } else {
            guard funding != .trial, !(funding == .byok && !supportsBYOK) else { throw Failure.unsafe }
        }
    }
}
struct Invite: Encodable { let code: String }
struct Credential: Encodable { let key: String }
struct FundingSelection: Encodable { let funding: Funding }

struct Pair: Encodable { let origin, challenge: String }
struct Paired: Codable { let token: String; let mode: Mode; let provider: String }

struct LocalLimits: Codable {
    let jobCents, totalCents, remainingCents, holdCents: Int
}

enum Budget: Codable {
    static let sponsoredPolicy = "openai-luna-medium-sponsored-1"
    struct Hosted: Codable {
        let policy: String
        let available: Bool
    }

    case local(LocalLimits)
    case hosted(Hosted)

    init(jobCents: Int, totalCents: Int, remainingCents: Int, holdCents: Int) {
        self = .local(LocalLimits(jobCents: jobCents, totalCents: totalCents,
                                  remainingCents: remainingCents, holdCents: holdCents))
    }

    init(from decoder: Decoder) throws {
        if let hosted = try? Hosted(from: decoder) { self = .hosted(hosted) }
        else { self = .local(try LocalLimits(from: decoder)) }
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .hosted(let terms): try terms.encode(to: encoder)
        case .local(let limits): try limits.encode(to: encoder)
        }
    }

    var local: LocalLimits? {
        if case .local(let limits) = self { return limits }
        return nil
    }

    var canBegin: Bool {
        switch self {
        case .hosted(let terms): terms.available
        case .local(let limits): limits.remainingCents >= limits.holdCents
        }
    }

    var consent: String {
        switch self {
        case .hosted(let terms): terms.policy
        case .local(let limits): "openai-luna-medium-1/\(limits.jobCents)/\(limits.totalCents)/\(limits.holdCents)"
        }
    }

    func sameLimits(as other: Budget) -> Bool { consent == other.consent }

    func validate(hosted: Bool = false) throws {
        switch self {
        case .hosted(let terms):
            guard hosted, terms.policy == Self.sponsoredPolicy else { throw Failure.unsafe }
        case .local(let limits):
            guard !hosted, limits.holdCents == 54, (limits.holdCents...1_000_000).contains(limits.jobCents),
                  (limits.jobCents...1_000_000).contains(limits.totalCents),
                  (0...limits.totalCents).contains(limits.remainingCents) else { throw Failure.unsafe }
        }
    }
}

struct Create: Codable {
    let id: String
    var audio: Bool
    var assets: [Asset]
}

struct Asset: Codable, Identifiable, Equatable {
    enum Kind: String, Codable {
        case photo, live, video
        var label: String { self == .live ? "Live Photo" : rawValue.capitalized }
        var icon: String { self == .live ? "livephoto" : self == .photo ? "photo" : "film" }
    }
    var id: String
    let kind: Kind
    var durationMs: Int
    let day, minute: Int
    var available: Bool

    var time: String { String(format: "%02d:%02d", minute / 60, minute % 60) }
}

struct Request: Codable, Identifiable, Equatable {
    enum Kind: String, Codable { case preview, frames, detail, clip, audio }
    let id, asset: String
    var kind: Kind
    var timesMs: [Int]
    var startMs, endMs: Int
    var crop: [Double]?

    func supports(start: Int, end: Int) -> Bool {
        guard kind == .frames || kind == .clip else { return false }
        if start == 0 && end == 0 { return Set(timesMs).count >= 3 }
        guard start >= 0, end > start,
              kind != .clip || (startMs <= start && end <= endMs) else { return false }
        return Set(timesMs.filter { (start..<end).contains($0) }).count >= 3
    }

    func check(_ source: Asset, audio: Bool) throws {
        guard Wire.opaque(id), asset == source.id, source.available,
              timesMs.count <= 9, timesMs.allSatisfy({ 0 <= $0 && $0 < source.durationMs }),
              zip(timesMs, timesMs.dropFirst()).allSatisfy(<) else { throw Failure.unsafe }
        if let crop {
            guard kind == .detail, crop.count == 4, crop.allSatisfy({ (0...1).contains($0) }),
                  crop[2] > 0, crop[3] > 0, crop[0] + crop[2] <= 1,
                  crop[1] + crop[3] <= 1 else { throw Failure.unsafe }
        }
        if kind == .clip || kind == .audio {
            guard startMs >= 0, endMs > startMs, endMs <= source.durationMs,
                  endMs - startMs <= 6000, timesMs.allSatisfy({ (startMs..<endMs).contains($0) })
            else { throw Failure.unsafe }
        } else if startMs != 0 || endMs != 0 { throw Failure.unsafe }
        switch kind {
        case .preview: guard source.kind != .video, timesMs.isEmpty else { throw Failure.unsafe }
        case .frames, .clip: guard source.kind != .photo, timesMs.count >= 3 else { throw Failure.unsafe }
        case .detail:
            guard timesMs.count <= 1, source.kind != .video || timesMs.count == 1 else { throw Failure.unsafe }
        case .audio: guard source.kind != .photo, audio, timesMs.isEmpty else { throw Failure.unsafe }
        }
    }
}

struct Upload: Encodable {
    let request: String
    let data: [Data]
    let timesMs: [Int]?

    init(observed: Request, data: [Data]) {
        request = observed.id
        self.data = data
        timesMs = observed.timesMs.isEmpty ? nil : observed.timesMs
    }
}
struct Action: Codable, Equatable {
    let action: String
    var asset: String?
    var other: String?
    var instruction: String?
    var enabled: Bool?
    var durationMs: Int?
    var revision: Int?
    var assets: [String]?

    var startsWork: Bool {
        ["resume", "retry", "available", "reassess", "compare"].contains(action)
    }

    var needsConsent: Bool { startsWork || (action == "audio" && enabled == true) }

    func checkRevision(_ current: Int) throws {
        if ["retry", "finish", "compare", "keep", "exclude"].contains(action) {
            guard revision == current else { throw Failure.http(409) }
        } else if revision != nil {
            throw Failure.unsafe
        }
    }

    static func replace(_ from: String, _ to: String) -> Action {
        Action(action: "replace", asset: from, other: to)
    }
}

struct Decision: Codable, Identifiable, Equatable {
    let asset, event, scene, reason: String
    let pick, locked: Bool
    let evidence: [String]
    let startMs, endMs: Int
    let quality: [String]
    var id: String { asset }
    var range: String {
        endMs == 0 ? "Whole take" :
            String(format: "%.2f – %.2f s", Double(startMs) / 1000, Double(endMs) / 1000)
    }
}

struct Job: Codable {
    enum Status: String, Codable { case waiting, reviewing, complete, partial, cancelled, failed }
    struct Usage: Codable { let input, output: Int; let usd: Double; let elapsedMs: Int }
    let id: String
    let audio: Bool
    let assets: [Asset]
    var status: Status
    let retryAllowed, resumeAllowed, newWorkAllowed: Bool
    let mode: Mode
    let provider: String
    let reviewed, revision: Int
    let requests: [Request]
    let decisions: [Decision]
    let bytes, originals, audioBytes: Int
    let usage: Usage
    let message: String
    var model: String?
    var effort: String?

    var picks: [Decision] { decisions.filter(\.pick) }
    var gaps: [Asset] { assets.filter { item in !decisions.contains { $0.asset == item.id } } }
    var running: Bool { status == .waiting || status == .reviewing }
    // Legacy and mixed histories cannot be attributed to the current release.
    var auditProvider: String {
        guard mode == .live else { return provider }
        guard let model, let effort else { return "\(provider) · Model history unavailable" }
        return "\(provider) · \(model) · \(effort) reasoning"
    }

    func validate(_ expected: Create, mode: Mode, revision: Int) throws {
        guard (model == nil && effort == nil) ||
                (mode == .live && model == "gpt-6-luna" && effort == "medium") else { throw Failure.unsafe }
        guard id == expected.id, UUID(uuidString: id) != nil, self.mode == mode, provider == mode.provider,
              assets == expected.assets, (1...128).contains(assets.count), self.revision >= revision,
              audio == expected.audio, originals == 0, bytes >= 0, (0...bytes).contains(audioBytes),
              usage.usd.isFinite, usage.usd >= 0, usage.elapsedMs >= 0, usage.input >= 0, usage.output >= 0,
              reviewed == decisions.count, Set(decisions.map(\.asset)).count == reviewed,
              Set(requests.map(\.id)).count == requests.count, requests.count <= 1024,
              !retryAllowed || status == .failed || status == .cancelled,
              !resumeAllowed || (status == .cancelled && !retryAllowed),
              !newWorkAllowed || status == .complete || status == .partial,
              (status == .waiting) == !requests.isEmpty || status == .reviewing,
              status != .complete || reviewed == assets.count else { throw Failure.unsafe }
        var taken = Set<String>()
        var photos = 0
        for decision in decisions {
            guard let item = assets.first(where: { $0.id == decision.asset }), item.available,
                  [decision.reason, decision.scene, decision.event].allSatisfy({
                      !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                  }), !decision.evidence.isEmpty,
                  decision.evidence.allSatisfy({ Wire.opaque($0) && taken.insert($0).inserted }),
                  Set(decision.quality).isSubset(of: ["blur","exposure","composition","expression","occlusion","framing"]),
                  (decision.startMs == 0 && decision.endMs == 0) ||
                    (item.kind == .video && decision.startMs >= 0 && decision.endMs > decision.startMs &&
                     decision.endMs <= item.durationMs) else { throw Failure.unsafe }
            if item.kind != .video && decision.pick { photos += 1 }
        }
        guard photos <= 9 else { throw Failure.unsafe }
        for request in requests {
            guard let source = assets.first(where: { $0.id == request.asset }), !taken.contains(request.id)
            else { throw Failure.unsafe }
            try request.check(source, audio: audio)
        }
    }
}
