import Foundation
import CryptoKit
import DeviceCheck

/// Only the public key identifier and a local library scope live here.
/// The App Attest private key never leaves the device's protected hardware.
enum DeviceAccess {
    struct Challenge: Codable { let challenge: String; let registered: Bool }
    struct Registration: Encodable { let key, challenge, attestation: String }
    static let challengePath = "/v3/device/challenge"
    static let registerPath = "/v3/device/register"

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
        let url = try file()
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data = try Data(contentsOf: url)
        guard !data.isEmpty else { return nil } // Locally revoked, never silently replace the key.
        let saved = try JSONDecoder().decode(Connection.self, from: data)
        guard saved.endpoint.hosted, Wire.base64URL43(saved.token) else { throw Failure.storage }
        return saved
    }

    static func clear() throws {
        try Data().write(to: file(), options: [.atomic, .completeFileProtection])
    }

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

    static func bootstrap(_ existing: Connection?) async throws -> Connection {
        guard Endpoint.internalBuild, let origin = Endpoint.hostedOrigin else { throw Failure.unsafe }
        #if DEBUG && targetEnvironment(simulator)
        guard Fixture.hosted, Fixture.isProvisioned else { throw Failure.unsupportedDevice }
        #else
        guard #available(iOS 27.0, *), DCAppAttestService.shared.isSupported else { throw Failure.unsupportedDevice }
        #endif
        let endpoint = Endpoint(origin: origin, pin: "", mode: .live)
        let phone: Connection
        if let existing {
            guard existing.endpoint == endpoint else { throw Failure.unsafe }
            phone = existing
        } else {
            let url = try file()
            guard !FileManager.default.fileExists(atPath: url.path) else { throw Failure.http(401) }
            #if DEBUG && targetEnvironment(simulator)
            let key = try SimulatorSigner.create()
            #else
            let identifier = try await DCAppAttestService.shared.generateKey()
            guard let data = Data(base64Encoded: identifier), data.count == 32 else { throw Failure.unsafe }
            let key = alias(data)
            #endif
            try Task.checkCancellation()
            phone = Connection(endpoint: endpoint, token: key, scope: UUID())
            // Commit identity before registration. Never swap keys on an ambiguous reply.
            try JSONEncoder().encode(phone).write(to: url, options: [.atomic, .completeFileProtection])
        }
        let first = try await challenge(phone.token, endpoint)
        if !first.registered {
            let message = hash(["register", phone.token, first.challenge])
            #if DEBUG && targetEnvironment(simulator)
            let proof = try SimulatorSigner.attest(message)
            #else
            let proof = try await DCAppAttestService.shared.attestKey(appleKey(phone.token), clientDataHash: message)
            #endif
            let body = Registration(key: phone.token, challenge: first.challenge, attestation: proof.base64EncodedString())
            let reply = try await API(endpoint: endpoint).send(registerPath, method: "POST", body: body)
            guard try Wire.decode([String: Bool].self, reply) == ["registered": true] else { throw Failure.unsafe }
        }
        return phone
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
