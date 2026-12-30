import Foundation
import CryptoKit
import Security

struct Connection: Codable {
    let endpoint: Endpoint
    let token: String
    let scope: UUID
    var budget: Budget?

    static func pair(_ scan: Scan) async throws -> Connection {
        try scan.check()
        let api = API(endpoint: scan.endpoint)
        let data = try await api.send("/v1/pair", method: "POST",
                                      body: Pair(origin: scan.origin, challenge: scan.challenge))
        let response = try Wire.decode(Paired.self, data)
        guard response.mode == scan.mode, response.provider == scan.provider,
              Wire.opaque(response.token, limit: 256) else { throw Failure.unsafe }
        var paired = Connection(endpoint: scan.endpoint, token: response.token, scope: UUID())
        if scan.mode == .live {
            do {
                paired.budget = try await paired.api.budget()
            } catch {
                try? await paired.api.remove()
                throw error
            }
        }
        return paired
    }

    static func claim(_ input: String) async throws -> Connection {
        guard let origin = Endpoint.hostedOrigin else { throw Failure.unsafe }
        let endpoint = Endpoint(origin: origin, pin: "", mode: .live)
        let response = try Wire.decode(Paired.self, await API(endpoint: endpoint).send(
            "/v3/invite/claim", method: "POST", body: Invite(code: try Endpoint.inviteCode(input))))
        guard response.mode == .live, response.provider == "OpenAI", Wire.base64URL43(response.token)
        else { throw Failure.unsafe }
        return Connection(endpoint: endpoint, token: response.token, scope: UUID())
    }

    var api: API { API(endpoint: endpoint, token: token) }
}

final class PinnedServer: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let url: URL
    let pin: String
    init(url: URL, pin: String) {
        self.url = url
        self.pin = pin
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    // Bind trust and redirect checks to the individual async byte stream as well as the session.
    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        urlSession(session, didReceive: challenge, completionHandler: completionHandler)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host == url.host, space.port == (url.port ?? 443),
              let trust = space.serverTrust else {
            return completionHandler(.cancelAuthenticationChallenge, nil)
        }
        if pin.isEmpty {
            // Hosted uses ordinary system trust, only for the exact build-reviewed origin.
            guard SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, space.host as CFString)) == errSecSuccess,
                  SecTrustEvaluateWithError(trust, nil)
            else { return completionHandler(.cancelAuthenticationChallenge, nil) }
            return completionHandler(.useCredential, URLCredential(trust: trust))
        }
        guard
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == pin,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, space.host as CFString)) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else {
            return completionHandler(.cancelAuthenticationChallenge, nil)
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

struct API {
    let endpoint: Endpoint
    var token: String?
    private(set) var permission: Budget?

    func allowing(_ terms: Budget?) throws -> API {
        guard endpoint.mode == .live else { return self }
        guard let terms else { throw Failure.missingBudget }
        try terms.validate(hosted: endpoint.hosted)
        var approved = self
        approved.permission = terms
        return approved
    }

    func checkServiceRoute(_ path: String, method: String, body: (any Encodable)?) throws {
        // Refuse hosted credential/funding mutations before encoding or transport,
        // regardless of cached service status or caller.
        if endpoint.hosted {
            guard path != "/v3/credentials", path != "/v3/funding",
                  !(body is Credential), !(body is FundingSelection),
                  path != "/v3/service" || (method == "GET" && body == nil)
            else { throw Failure.unsafe }
        }
    }

    func send(_ path: String, method: String = "GET", body: (any Encodable)? = nil) async throws -> Data {
        try checkServiceRoute(path, method: method, body: body)
        var base = try endpoint.checkedURL()
        var pin = endpoint.pin
        #if DEBUG && targetEnvironment(simulator)
        if endpoint.hosted && (Fixture.hosted || Fixture.isProvisioned) {
            guard Fixture.hosted else { throw Failure.unsafe }
            // The fixture cannot fall through to the public host, even with a missing or bad pin.
            let bytes = try Data(contentsOf: Fixture.root.appending(path: "hosted.json"))
            let loop = try Wire.decode(Endpoint.self, bytes)
            guard Fixture.isProvisioned, loop.mode == .live, !loop.hosted,
                  try loop.checkedURL().host == "127.0.0.1" else { throw Failure.unsafe }
            base = try loop.checkedURL()
            pin = loop.pin
        }
        #endif
        let v3 = ["/v3/invite/claim", "/v3/service", "/v3/credentials", "/v3/funding"]
        guard path.hasPrefix("/v1/") || path.hasPrefix("/v2/") || v3.contains(path), !path.contains(".."), !path.contains("//"),
              let url = URL(string: base.absoluteString + path), url.host == base.host, url.port == base.port,
              url.query == nil, url.fragment == nil else { throw Failure.unsafe }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if path.hasPrefix("/v2/"), method == "POST" {
            guard let permission else { throw Failure.missingBudget }
            request.setValue(permission.consent, forHTTPHeaderField: "X-Curator-Consent")
        }
        request.setValue("1", forHTTPHeaderField: "X-Curator-Settings")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            let data = try encoder.encode(body)
            guard data.count <= 5 * 1024 * 1024 else { throw Failure.http(413) }
            request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 45
        configuration.tlsMinimumSupportedProtocolVersion = .TLSv12
        let delegate = PinnedServer(url: base, pin: pin)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            try Task.checkCancellation()
            let (stream, response) = try await session.bytes(for: request, delegate: delegate)
            guard let http = response as? HTTPURLResponse, http.url == url else { throw Failure.unsafe }
            guard (200...299).contains(http.statusCode) else { throw Failure.http(http.statusCode) }
            guard response.mimeType == "application/json" else { throw Failure.unsafe }
            var bytes = Data()
            for try await byte in stream {
                guard bytes.count < 2 * 1024 * 1024 else { throw Failure.unsafe }
                bytes.append(byte)
            }
            try Task.checkCancellation()
            return bytes
        } catch let error as URLError {
            try Task.checkCancellation()
            switch error.code {
            case .cancelled, .serverCertificateUntrusted, .secureConnectionFailed,
                 .serverCertificateHasBadDate, .userCancelledAuthentication: throw Failure.pin
            default: throw Failure.disconnected
            }
        }
    }

    func service(_ path: String = "/v3/service", method: String = "GET",
                 body: (any Encodable)? = nil) async throws -> ServiceStatus? {
        do {
            let value = try Wire.decode(ServiceStatus.self, await send(path, method: method, body: body))
            try value.validate(hosted: endpoint.hosted)
            return value
        } catch Failure.http(404) where !endpoint.hosted && path == "/v3/service" {
            return nil
        }
    }

    func budget() async throws -> Budget {
        do {
            let limits = try Wire.decode(Budget.self, await send("/v2/budget"))
            try limits.validate(hosted: endpoint.hosted)
            return limits
        } catch Failure.http(404) {
            throw Failure.missingBudget
        }
    }

    func job(_ id: String, route: String = "", body: (any Encodable)? = nil) async throws -> Job {
        guard UUID(uuidString: id) != nil else { throw Failure.unsafe }
        // Old hosts only implement v1. Never downgrade a live work command
        // even if the host was replaced since we fetched its limits.
        let work = body is Create || route == "/evidence" || (body as? Action)?.needsConsent == true
        let jobs = endpoint.mode == .live && work ? "/v2/jobs" : "/v1/jobs"
        let path = body is Create ? jobs : jobs + "/" + id + route
        return try Wire.decode(Job.self, await send(path, method: body == nil ? "GET" : "POST", body: body))
    }

    func remove(_ id: String? = nil) async throws {
        let path = id.map { "/v1/jobs/" + $0 } ?? "/v1/device"
        let values = try Wire.decode([String: Bool].self, await send(path, method: "DELETE"))
        guard values == [id == nil ? "revoked" : "deleted": true] else { throw Failure.unsafe }
    }
}

enum Keychain {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "Weekend") + ".pair",
        kSecAttrAccount as String: "review",
        kSecAttrSynchronizable as String: false
    ]
    static func read() throws -> Connection? {
        var search = query
        search[kSecReturnData as String] = true
        var value: CFTypeRef?
        let result = SecItemCopyMatching(search as CFDictionary, &value)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let data = value as? Data else { throw Failure.storage }
        return try JSONDecoder().decode(Connection.self, from: data)
    }

    static func save(_ connection: Connection) throws {
        var item = query
        item[kSecValueData as String] = try JSONEncoder().encode(connection)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw Failure.storage }
    }

    static func clear() throws {
        let result = SecItemDelete(query as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw Failure.storage }
    }
}
