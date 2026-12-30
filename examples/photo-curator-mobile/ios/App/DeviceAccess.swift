import Foundation
import CryptoKit
import DeviceCheck

/// Store only the public key ID, local scope and short-lived registration state.
/// The App Attest private key never leaves the device's protected hardware.
enum DeviceAccess {
    struct Challenge: Codable { let challenge: String; let registered: Bool }
    struct Registration: Encodable { let key, challenge, attestation: String }
    static let challengePath = "/v3/device/challenge"
    static let registerPath = "/v3/device/register"
    static let reconcilePath = "/v3/device/reconcile"

    enum State: Codable {
        case empty
        case generated(Connection)
        case pending(Connection, challenge: String, issued: Date)
        case registering(Connection, challenge: String)
        case registered(Connection)
        case revoked

        var connection: Connection? {
            if case .registered(let phone) = self { return phone }
            return nil
        }
    }

    private static func file() throws -> URL {
        var directory = URL.applicationSupportDirectory.appending(path: "Installation", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                               attributes: [.protectionKey: FileProtectionType.complete])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory.appending(path: "session.json")
    }

    static func read() throws -> Connection? {
        guard Endpoint.internalBuild else {
            let saved = try Keychain.read()
            return saved?.endpoint.hosted == true ? nil : saved
        }
        return try load().connection
    }

    private static func load() throws -> State {
        let url = try file()
        guard FileManager.default.fileExists(atPath: url.path) else { return .empty }
        let data = try Data(contentsOf: url)
        guard !data.isEmpty else { return .revoked }
        let state = try JSONDecoder().decode(State.self, from: data)
        switch state {
        case .generated(let phone), .pending(let phone, _, _), .registering(let phone, _), .registered(let phone):
            guard phone.endpoint.hosted, phone.endpoint.origin == Endpoint.hostedOrigin,
                  phone.endpoint.mode == .live, Wire.base64URL43(phone.token) else { throw Failure.storage }
        case .empty, .revoked: break
        }
        return state
    }

    private static func save(_ state: State) throws {
        try JSONEncoder().encode(state).write(to: file(), options: [.atomic, .completeFileProtection])
    }

    static func clear() throws { try save(.revoked) }

    static func hash(_ parts: [String]) -> Data {
        Data(SHA256.hash(data: Data((["photo-curator-v1"] + parts).joined(separator: "\n").utf8)))
    }

    private static func alias(_ bytes: Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private static func appleKey(_ key: String) throws -> String {
        guard Wire.base64URL43(key) else { throw Failure.unsafe }
        return key.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + "="
    }

    /// Persist the challenge before asking Apple, then mark the registration
    /// uncertain before the first write to the gateway. Never retry that POST.
    @MainActor struct Enrollment {
        let endpoint: Endpoint
        let save: (State) throws -> Void
        let generate: () async throws -> String
        let challenge: (String) async throws -> Challenge
        let attest: (String, Data) async throws -> Data
        let register: (Registration) async throws -> Void
        let reconcile: (String, String) async throws -> Bool
        var now: () -> Date = Date.init

        private func valid(_ issued: Date) -> Bool {
            (0..<90).contains(now().timeIntervalSince(issued))
        }

        func run(_ state: State) async throws -> Connection {
            try Task.checkCancellation()
            switch state {
            case .revoked:
                throw Failure.http(401)
            case .registered(let phone):
                return phone  // Only signed requests can use a registered installation.
            case .registering(let phone, let nonce):
                let committed = try await reconcile(phone.token, nonce)
                try Task.checkCancellation()
                if committed {
                    try save(.registered(phone))
                    return phone
                }
                // A confirmed negative also fences any late registration.
                try save(.empty)
            case .pending(let phone, let nonce, let issued):
                if valid(issued) { return try await submit(phone, nonce, issued) }
                // No gateway write occurred. An expired challenge cannot be reused.
                try save(.empty)
            case .generated(let phone):
                return try await begin(phone)
            case .empty: break
            }
            let key = try await generate()
            try Task.checkCancellation()
            guard Wire.base64URL43(key) else { throw Failure.unsafe }
            let phone = Connection(endpoint: endpoint, token: key, scope: UUID())
            try save(.generated(phone))
            return try await begin(phone)
        }

        private func begin(_ phone: Connection) async throws -> Connection {
            let issued = now()
            let first = try await challenge(phone.token)
            try Task.checkCancellation()
            if first.registered {
                try save(.registered(phone))
                return phone
            }
            guard valid(issued), Wire.base64URL43(first.challenge) else { throw Failure.unavailable }
            try save(.pending(phone, challenge: first.challenge, issued: issued))
            return try await submit(phone, first.challenge, issued)
        }

        private func submit(_ phone: Connection, _ nonce: String, _ issued: Date) async throws -> Connection {
            let proof: Data
            do {
                proof = try await attest(phone.token, hash(["register", phone.token, nonce]))
            } catch {
                try Task.checkCancellation()
                // Apple requires exactly the same key and clientDataHash on
                // serverUnavailable. Other attestation failures precede any POST.
                if (error as? DCError)?.code == .serverUnavailable { throw error }
                try save(.empty)
                throw Failure.registrationFailed
            }
            try Task.checkCancellation()
            guard valid(issued) else {
                try save(.empty)
                throw Failure.unavailable
            }
            try save(.registering(phone, challenge: nonce))
            try await register(Registration(key: phone.token, challenge: nonce,
                                            attestation: proof.base64EncodedString()))
            try Task.checkCancellation()
            try save(.registered(phone))
            return phone
        }
    }

    @MainActor static func bootstrap(_ existing: Connection?) async throws -> Connection {
        guard Endpoint.internalBuild, let origin = Endpoint.hostedOrigin else { throw Failure.unsafe }
        #if DEBUG && targetEnvironment(simulator)
        guard Fixture.hosted, Fixture.isProvisioned else { throw Failure.unsupportedDevice }
        #else
        guard #available(iOS 27.0, *), DCAppAttestService.shared.isSupported else { throw Failure.unsupportedDevice }
        #endif
        let endpoint = Endpoint(origin: origin, pin: "", mode: .live)
        let state = try load()
        guard existing?.scope == state.connection?.scope else { throw Failure.storage }
        let api = API(endpoint: endpoint)
        return try await Enrollment(endpoint: endpoint, save: save, generate: {
            #if DEBUG && targetEnvironment(simulator)
            return try SimulatorSigner.create()
            #else
            let identifier = try await DCAppAttestService.shared.generateKey()
            guard let data = Data(base64Encoded: identifier), data.count == 32 else { throw Failure.unsafe }
            return alias(data)
            #endif
        }, challenge: { try await challenge($0, endpoint) }, attest: { key, message in
            #if DEBUG && targetEnvironment(simulator)
            return try SimulatorSigner.attest(message)
            #else
            return try await DCAppAttestService.shared.attestKey(appleKey(key), clientDataHash: message)
            #endif
        }, register: { body in
            let reply = try await api.send(registerPath, method: "POST", body: body)
            guard try Wire.decode([String: Bool].self, reply) == ["registered": true] else { throw Failure.unsafe }
        }, reconcile: { key, nonce in
            let reply = try await api.send(reconcilePath, method: "POST", body: ["key": key, "challenge": nonce])
            let result = try Wire.decode([String: Bool].self, reply)
            guard result.count == 1, let committed = result["registered"] else { throw Failure.unsafe }
            return committed
        }).run(state)
    }

    private static func challenge(_ key: String, _ endpoint: Endpoint) async throws -> Challenge {
        let data = try await API(endpoint: endpoint).send(challengePath, method: "POST", body: ["key": key])
        let reply = try Wire.decode(Challenge.self, data)
        guard Wire.base64URL43(reply.challenge) else { throw Failure.unsafe }
        return reply
    }

    static func signed(_ request: URLRequest, key: String, path: String, endpoint: Endpoint) async throws -> URLRequest {
        #if !(DEBUG && targetEnvironment(simulator))
        guard #available(iOS 27.0, *), DCAppAttestService.shared.isSupported else { throw Failure.unsupportedDevice }
        #endif
        let nonce = try await challenge(key, endpoint)
        guard nonce.registered, let method = request.httpMethod else { throw Failure.http(401) }
        let checksum = SHA256.hash(data: request.httpBody ?? Data()).map { String(format: "%02x", $0) }.joined()
        let message = hash(["request", key, nonce.challenge, method, path, checksum,
                            request.value(forHTTPHeaderField: "X-Curator-Consent") ?? ""])
        #if DEBUG && targetEnvironment(simulator)
        let assertion = try SimulatorSigner.assertion(message)
        #else
        let assertion = try await DCAppAttestService.shared.generateAssertion(appleKey(key), clientDataHash: message)
        #endif
        var signed = request
        signed.setValue(checksum, forHTTPHeaderField: "X-Curator-Body")
        signed.setValue(nonce.challenge, forHTTPHeaderField: "X-Curator-Challenge")
        signed.setValue(assertion.base64EncodedString(), forHTTPHeaderField: "X-Curator-Assertion")
        return signed
    }

    #if DEBUG && targetEnvironment(simulator)
    private enum SimulatorSigner {
        static var file: URL { Fixture.root.appending(path: "simulator-signing-fixture") }
        static func create() throws -> String {
            let key = P256.Signing.PrivateKey()
            try key.rawRepresentation.write(to: file, options: [.atomic, .completeFileProtection])
            return alias(Data(SHA256.hash(data: key.publicKey.x963Representation)))
        }
        static func attest(_ message: Data) throws -> Data {
            let fault = Fixture.root.appending(path: "attestation-failure-once")
            if FileManager.default.fileExists(atPath: fault.path) {
                try FileManager.default.removeItem(at: fault)
                throw DCError(.invalidKey)
            }
            let key = try P256.Signing.PrivateKey(rawRepresentation: Data(contentsOf: file))
            return try key.publicKey.x963Representation + key.signature(for: message).derRepresentation
        }
        static func assertion(_ message: Data) throws -> Data {
            let key = try P256.Signing.PrivateKey(rawRepresentation: Data(contentsOf: file))
            let url = Fixture.root.appending(path: "simulator-assertion-counter")
            let prior = FileManager.default.fileExists(atPath: url.path) ?
                try JSONDecoder().decode(UInt32.self, from: Data(contentsOf: url)) : 0
            try JSONEncoder().encode(prior + 1).write(to: url, options: .atomic)
            var next = (prior + 1).bigEndian
            let count = Data(bytes: &next, count: 4)
            return try count + key.signature(for: count + message).derRepresentation
        }
    }
    #endif
}
