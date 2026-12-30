import XCTest
import Photos
@testable import Weekend

final class ContractTests: XCTestCase {
    func testHostedRedirectCannotForwardSecretOrMedia() throws {
        let origin = try XCTUnwrap(URL(string: Endpoint.reviewedHostedOrigin))
        let other = try XCTUnwrap(URL(string: "https://example.invalid"))
        let delegate = PinnedServer(url: origin, pin: "")
        let session = URLSession(configuration: .ephemeral)
        let task = session.dataTask(with: origin)
        defer { task.cancel(); session.invalidateAndCancel() }
        let response = try XCTUnwrap(HTTPURLResponse(url: origin, statusCode: 307,
                                                      httpVersion: nil, headerFields: ["Location": other.absoluteString]))
        var request = URLRequest(url: other)
        request.httpMethod = "POST"
        request.httpBody = Data("synthetic".utf8)
        request.setValue("Bearer synthetic", forHTTPHeaderField: "Authorization")
        let refused = expectation(description: "redirect denied")
        delegate.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: request) {
            XCTAssertNil($0)
            refused.fulfill()
        }
        wait(for: [refused], timeout: 1)
    }

    func testHostedInviteAndServiceContract() throws {
        let code = String(repeating: "a", count: 43)
        XCTAssertEqual(try Endpoint.inviteCode(code), code)
        XCTAssertEqual(try Endpoint.inviteCode("https://photo-curator-staging.innosage.co:8443/invite?code=" + code), code)
        for invalid in ["short", String(repeating: "a", count: 42), code + "a", "." + code.dropFirst(), "https://evil.example/invite?code=" + code,
                        "https://photo-curator-staging.innosage.co:8443/invite?code=" + code + "&code=" + code,
                        "https://photo-curator-staging.innosage.co:443/invite?code=" + code,
                        "https://photo-curator-staging.innosage.co/invite?code=" + code,
                        "https://photo-curator-staging.innosage.co:08443/invite?code=" + code,
                        "https://photo-curator-staging.innosage.co:8444/invite?code=" + code,
                        "https://PHOTO-CURATOR-STAGING.innosage.co:8443/invite?code=" + code,
                        "https://photo-curator-staging.innosage.co:8443/invite?code=" + code + "#x"] {
            XCTAssertThrowsError(try Endpoint.inviteCode(invalid))
        }
        XCTAssertThrowsError(try Endpoint(origin: "https://evil.example", pin: "", mode: .live).checkedURL())
        XCTAssertThrowsError(try Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .fixture).checkedURL())
        if Endpoint.hostedOrigin == nil {
            XCTAssertThrowsError(try Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live).checkedURL())
        }
        let status = try Wire.decode(ServiceStatus.self, Data(#"{"funding":"trial","ready":true,"supportsBYOK":false,"provider":"OpenAI"}"#.utf8))
        XCTAssertNoThrow(try status.validate(hosted: true))
        XCTAssertThrowsError(try status.validate(hosted: false))
        XCTAssertNoThrow(try ServiceStatus(funding: .trial, ready: false, supportsBYOK: false, provider: "OpenAI").validate(hosted: true))
        XCTAssertNoThrow(try ServiceStatus(funding: .disabled, ready: false, supportsBYOK: false, provider: "OpenAI").validate(hosted: true))
        for funding in [Funding.trial, .disabled, .owner, .byok] {
            XCTAssertThrowsError(try ServiceStatus(funding: funding, ready: false, supportsBYOK: true, provider: "OpenAI").validate(hosted: true))
        }
        for funding in [Funding.owner, .byok] {
            XCTAssertThrowsError(try ServiceStatus(funding: funding, ready: true, supportsBYOK: false, provider: "OpenAI").validate(hosted: true))
            XCTAssertNoThrow(try ServiceStatus(funding: funding, ready: true, supportsBYOK: true, provider: "OpenAI").validate(hosted: false))
        }
        XCTAssertThrowsError(try ServiceStatus(funding: .trial, ready: true, supportsBYOK: false, provider: "other").validate(hosted: true))
        // Test only a pure local request-admission guard; never make a hosted request.
        // A denied mutation cannot reach transport even in a hosted-configured build.
        let endpoint = Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live)
        let api = API(endpoint: endpoint, token: "synthetic")
        let selfHost = API(endpoint: Endpoint(origin: "https://10.0.0.1:8743", pin: String(repeating: "a", count: 64), mode: .live), token: "synthetic")
        let forbidden: [(String, String, (any Encodable)?)] = [
            ("/v3/credentials", "POST", Credential(key: "sk-synthetic") as any Encodable),
            ("/v3/credentials", "DELETE", nil),
            ("/v3/funding", "POST", FundingSelection(funding: .trial)),
            ("/v3/service", "POST", nil),
            ("/v1/jobs", "POST", Credential(key: "sk-synthetic"))
        ]
        for (path, method, body) in forbidden {
            XCTAssertThrowsError(try api.checkServiceRoute(path, method: method, body: body))
            XCTAssertNoThrow(try selfHost.checkServiceRoute(path, method: method, body: body))
        }
        // Read-only status and lifecycle requests must survive disabled AI.
        for (path, method) in [("/v3/service", "GET"), ("/v1/device", "DELETE"), ("/v1/jobs/test", "DELETE")] {
            XCTAssertNoThrow(try api.checkServiceRoute(path, method: method, body: nil))
        }
        XCTAssertTrue(Wire.ownKey("sk-" + String(repeating: "_", count: 512)))
        XCTAssertTrue(Wire.ownKey("sk-Az0-_123"))
        for invalid in ["sk-1234567", "sk-1234567.", "sk-" + String(repeating: "a", count: 513), "sk-１２３４５６７８", "abcd1234"] {
            XCTAssertFalse(Wire.ownKey(invalid))
        }
        XCTAssertThrowsError(try Wire.decode(ServiceStatus.self, Data(#"{"funding":"trial","ready":true,"supportsBYOK":true,"provider":"OpenAI","key":"unexpected"}"#.utf8)))
        XCTAssertThrowsError(try ServiceStatus(funding: .disabled, ready: true, supportsBYOK: false, provider: "OpenAI").validate(hosted: true))
        XCTAssertThrowsError(try Wire.decode(ServiceStatus.self, Data(#"{"funding":"trial","ready":true,"provider":"OpenAI"}"#.utf8)))
        for available in [true, false] {
            let terms = try Wire.decode(Budget.self, Data("""
                {"policy":"openai-luna-medium-sponsored-1","available":\(available)}
                """.utf8))
            XCTAssertNoThrow(try terms.validate(hosted: true))
            XCTAssertEqual(terms.canBegin, available)
            XCTAssertNil(terms.local)
            XCTAssertNoThrow(try api.allowing(terms))
            XCTAssertThrowsError(try selfHost.allowing(terms))
        }
        XCTAssertThrowsError(try Wire.decode(Budget.self, Data(#"{"policy":"openai-luna-medium-sponsored-1","available":true,"remainingCents":110}"#.utf8)))
        XCTAssertThrowsError(try api.allowing(.hosted(.init(policy: "other", available: true))))
        for invalid in [
            Budget(jobCents: 110, totalCents: 110, remainingCents: 110, holdCents: 54),
            Budget(jobCents: 100, totalCents: 110, remainingCents: 100, holdCents: 54),
            Budget(jobCents: 110, totalCents: 120, remainingCents: 110, holdCents: 54),
            Budget(jobCents: 120, totalCents: 120, remainingCents: 110, holdCents: 54),
        ] {
            XCTAssertThrowsError(try invalid.validate(hosted: true))
            XCTAssertThrowsError(try api.allowing(invalid))
            XCTAssertNoThrow(try selfHost.allowing(invalid))
        }
        let hostedLimit = Failure.http(429).description(hosted: true)
        XCTAssertTrue(hostedLimit.contains("paused"))
        XCTAssertTrue(hostedLimit.contains("saved choices"))
        XCTAssertFalse(hostedLimit.contains("another review"))
        XCTAssertTrue(Failure.http(429).description(hosted: false).contains("another review"))
    }


    func testSelectionReindexesOnlyChosenAvailableLocalItems() throws {
        let catalog = Catalog(items: (1...4).map { n in
            LocalItem(asset: Asset(id: "a00\(n)", kind: .photo, durationMs: 0,
                                   day: 1, minute: n, available: n != 3), localIdentifier: "local-\(n)")
        }, title: "Sample")
        let selected = catalog.selecting(["a004", "a002", "a003", "unknown"])
        XCTAssertEqual(selected.items.map(\.id), ["a001", "a002"])
        XCTAssertEqual(selected.items.map(\.localIdentifier), ["local-2", "local-4"])
        XCTAssertEqual(selected.items.map(\.asset.minute), [2, 4])
        XCTAssertTrue(catalog.selecting([]).items.isEmpty)
        XCTAssertEqual(catalog.items.last?.id, "a004")
    }

    @MainActor func testSyntheticHostedClaimStatusBudgetAndConsent() async throws {
        let token = String(repeating: "z", count: 43)
        let code = String(repeating: "a", count: 43)
        let endpoint = Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live)
        let phone = Connection(endpoint: endpoint, token: token, scope: UUID())
        defer { try? LibraryStore(scope: phone.scope).clear() }
        var claims = 0, saves = 0, revokes = 0, creates = 0
        var enabled = false, budgetAvailable = true, malicious = false, legacy = false
        var checks = 0, budgets = 0
        let exact = Budget.hosted(.init(policy: Budget.sponsoredPolicy, available: true))
        var terms = exact
        let app = Curator(readConnection: { nil }, requestClaim: { received in
            XCTAssertEqual(received, code)
            claims += 1
            return phone
        }, persistConnection: { saved in
            XCTAssertEqual(saved.scope, phone.scope)
            XCTAssertEqual(saved.token, token)
            saves += 1
        }, revokeClaim: { _ in revokes += 1 }, requestService: { api in
            XCTAssertEqual(api.endpoint, endpoint)
            XCTAssertEqual(api.token, token)
            checks += 1
            if legacy { return nil }
            return ServiceStatus(funding: enabled ? .trial : .disabled, ready: enabled,
                                 supportsBYOK: malicious, provider: "OpenAI")
        }, requestBudget: { _ in
            budgets += 1
            if !budgetAvailable { throw Failure.disconnected }
            return terms
        }, createJob: { _, _ in
            creates += 1
            throw Failure.unsafe
        })
        app.sheet = .invite
        app.claimInvite(code)
        await app.task?.value
        XCTAssertEqual(app.connection?.scope, phone.scope)
        XCTAssertEqual(claims, 1)
        XCTAssertEqual(saves, 1)
        XCTAssertEqual(revokes, 0)
        XCTAssertTrue(app.serviceChecked)
        XCTAssertTrue(app.serviceBlocked)
        let catalog = Catalog(items: [LocalItem(asset: Asset(id: "a001", kind: .photo, durationMs: 0,
                                                              day: 0, minute: 80, available: true))], title: "Sample")
        XCTAssertThrowsError(try app.present(catalog))
        enabled = true
        app.refreshService()
        await app.task?.value
        XCTAssertFalse(app.serviceBlocked)
        XCTAssertEqual(app.fundingLabel, "InnoSage covers the AI review")
        try app.present(catalog)
        XCTAssertEqual(app.sheet, .approve)
        app.start(audio: false, allowAI: false)
        XCTAssertNil(app.task)
        XCTAssertEqual(creates, 0)
        let prior = checks
        app.changeService(key: "sk-synthetic")
        app.changeService(remove: true)
        app.changeService(funding: .trial)
        XCTAssertNil(app.task)
        XCTAssertEqual(checks, prior)
        // A previously approved display cannot be used after incompatible or
        // legacy hosted status arrives. Neither status may trigger a budget read.
        for isLegacy in [false, true] {
            malicious = !isLegacy
            legacy = isLegacy
            let before = budgets
            app.refreshService()
            await app.task?.value
            XCTAssertTrue(app.serviceBlocked)
            XCTAssertFalse(app.serviceChecked)
            XCTAssertNil(app.connection?.budget)
            XCTAssertNil(app.serviceStatus)
            XCTAssertEqual(app.fundingLabel, "AI service unconfirmed")
            XCTAssertEqual(budgets, before)
            app.start(audio: false, allowAI: true)
            XCTAssertNil(app.task)
            XCTAssertEqual(creates, 0)
        }
        malicious = false
        legacy = false
        // Reject every legacy individual balance, including the old exact terms.
        // The app cannot present or consent while any such response is cached.
        let invalid = [
            Budget(jobCents: 110, totalCents: 110, remainingCents: 110, holdCents: 54),
            Budget(jobCents: 110, totalCents: 111, remainingCents: 110, holdCents: 54),
            Budget(jobCents: 111, totalCents: 111, remainingCents: 110, holdCents: 54),
            Budget(jobCents: 100, totalCents: 110, remainingCents: 100, holdCents: 54),
            Budget(jobCents: 110, totalCents: 110, remainingCents: 110, holdCents: 55),
            Budget(jobCents: 110, totalCents: 110, remainingCents: 111, holdCents: 54),
            Budget(jobCents: 110, totalCents: 110, remainingCents: -1, holdCents: 54),
        ]
        for invalidTerms in invalid {
            terms = invalidTerms
            app.refreshService()
            await app.task?.value
            XCTAssertFalse(app.serviceChecked)
            XCTAssertTrue(app.serviceBlocked)
            XCTAssertNil(app.connection?.budget)
            XCTAssertThrowsError(try app.present(catalog))
            app.start(audio: false, allowAI: true)
            XCTAssertNil(app.task)
            XCTAssertEqual(creates, 0)
        }
        terms = Budget.hosted(.init(policy: Budget.sponsoredPolicy, available: false))
        app.refreshService()
        await app.task?.value
        XCTAssertTrue(app.serviceChecked)
        XCTAssertTrue(app.blockedByBalance)
        app.start(audio: false, allowAI: true)
        XCTAssertNil(app.task)
        XCTAssertEqual(creates, 0)
        terms = exact
        budgetAvailable = false
        app.refreshService()
        await app.task?.value
        XCTAssertTrue(app.serviceBlocked)
        XCTAssertFalse(app.serviceChecked)
        XCTAssertNil(app.connection?.budget)
        app.start(audio: false, allowAI: true)
        XCTAssertNil(app.task)
        XCTAssertEqual(creates, 0)
        XCTAssertEqual(claims, 1)
    }

    @MainActor func testLostClaimNeverRepeatedAndRevokesExactToken() async throws {
        let endpoint = Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live)
        let phone = Connection(endpoint: endpoint, token: String(repeating: "z", count: 43), scope: UUID())
        defer { try? LibraryStore(scope: phone.scope).clear() }
        var requests = 0
        let revoked = expectation(description: "exact lost token revoked")
        let app = Curator(readConnection: { nil }, requestClaim: { _ in
            requests += 1
            return phone
        }, persistConnection: { _ in throw Failure.storage }, revokeClaim: { received in
            XCTAssertEqual(received.scope, phone.scope)
            XCTAssertEqual(received.token, phone.token)
            revoked.fulfill()
        }, requestService: { _ in XCTFail("lost connection sent status request"); return nil })
        app.sheet = .invite
        app.claimInvite(String(repeating: "a", count: 43))
        await app.task?.value
        await fulfillment(of: [revoked], timeout: 1)
        XCTAssertNil(app.connection)
        XCTAssertEqual(requests, 1)
        XCTAssertEqual(app.notice, Failure.lostInvite.localizedDescription)
    }


    @MainActor func testSelfHostForegroundDiscoverAndLegacyCompatibility() async throws {
        let endpoint = Endpoint(origin: "https://10.0.0.1:8743", pin: String(repeating: "a", count: 64), mode: .live)
        let phone = Connection(endpoint: endpoint, token: "synthetic", scope: UUID())
        defer { try? LibraryStore(scope: phone.scope).clear() }
        var legacy = false
        var checks = 0
        let app = Curator(readConnection: { phone }, requestService: { _ in
            checks += 1
            return legacy ? nil : ServiceStatus(funding: .disabled, ready: false, supportsBYOK: true, provider: "OpenAI")
        }, requestBudget: { _ in Budget(jobCents: 100, totalCents: 300, remainingCents: 300, holdCents: 54) })
        XCTAssertTrue(app.serviceBlocked)
        XCTAssertFalse(app.serviceChecked)
        app.foreground()
        await app.task?.value
        XCTAssertEqual(checks, 1)
        XCTAssertTrue(app.serviceBlocked)
        XCTAssertTrue(app.serviceChecked)
        XCTAssertEqual(app.serviceStatus?.funding, .disabled)
        app.background()
        XCTAssertFalse(app.serviceChecked)
        legacy = true
        app.foreground()
        await app.task?.value
        XCTAssertEqual(checks, 2)
        XCTAssertFalse(app.serviceBlocked)
        XCTAssertTrue(app.serviceChecked)
        XCTAssertNil(app.serviceStatus)
    }


    @MainActor func testHosted503RetainsReviewAndReconcilesBeforeRetry() async throws {
        let endpoint = Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live)
        let phone = Connection(endpoint: endpoint, token: String(repeating: "z", count: 43), scope: UUID())
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        var creates = [String](), reads = [String]()
        var held = true
        let app = Curator(readConnection: { phone }, requestService: { _ in
            ServiceStatus(funding: .trial, ready: true, supportsBYOK: false, provider: "OpenAI")
        }, requestBudget: { _ in
            Budget.hosted(.init(policy: Budget.sponsoredPolicy, available: true))
        }, createJob: { _, body in
            creates.append(body.id)
            throw Failure.http(503)
        }, requestJob: { _, id, action in
            XCTAssertNil(action)
            reads.append(id)
            throw Failure.http(held ? 503 : 404)
        })
        app.refreshService()
        await app.task?.value
        let item = LocalItem(asset: Asset(id: "a001", kind: .photo, durationMs: 0, day: 0, minute: 80, available: true))
        try app.present(Catalog(items: [item], title: "Sample"))
        app.start(audio: false, allowAI: true)
        await app.task?.value
        let id = try XCTUnwrap(app.selected?.id)
        XCTAssertEqual(creates, [id])
        XCTAssertEqual(try disk.load().map(\.id), [id])
        XCTAssertTrue(app.serviceBlocked)
        XCTAssertTrue(app.notice?.contains("No request is retried automatically") == true)
        // Neither a held status read nor an ordinary confirmed-missing status read creates anything.
        app.refresh()
        await app.task?.value
        XCTAssertEqual(reads, [id])
        XCTAssertEqual(creates, [id])
        XCTAssertEqual(app.selected?.id, id)
        held = false
        app.refresh()
        await app.task?.value
        XCTAssertEqual(reads, [id, id])
        XCTAssertEqual(creates, [id])
        // Only deliberate Check & continue, then fresh consent, then another
        // deliberate continuation may create the exact same ID.
        app.refresh(continueWork: true, recreate: true)
        await app.task?.value
        XCTAssertEqual(app.sheet, .approve)
        XCTAssertEqual(creates, [id])
        app.start(audio: false, allowAI: true)
        XCTAssertNil(app.task)
        XCTAssertEqual(creates, [id])
        app.refresh(continueWork: true, recreate: true)
        await app.task?.value
        XCTAssertEqual(creates, [id, id])
        XCTAssertEqual(try disk.load().map(\.id), [id])
    }


    @MainActor func testHosted503PreservesUnconfirmedEvidenceAndManualCancel() async throws {
        let endpoint = Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live)
        let phone = Connection(endpoint: endpoint, token: String(repeating: "z", count: 43), scope: UUID())
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        let base = try Wire.decode(Job.self, sample("job"))
        let waiting = Job(id: base.id, audio: base.audio, assets: base.assets, status: .waiting,
                          retryAllowed: false, resumeAllowed: false, newWorkAllowed: false,
                          mode: .live, provider: "OpenAI", reviewed: base.reviewed, revision: base.revision,
                          requests: base.requests, decisions: base.decisions, bytes: base.bytes,
                          originals: 0, audioBytes: base.audioBytes, usage: base.usage, message: "Waiting")
        var review = Review(catalog: Catalog(items: base.assets.map { LocalItem(asset: $0) }, title: "Saved"), audio: base.audio, id: base.id)
        let preview = Request(id: "r001", asset: "a001", kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        review.inFlight = Receipt(request: preview, bytes: base.bytes)
        try review.accept(waiting, mode: .live)
        let pending = Receipt(request: try XCTUnwrap(waiting.requests.first), bytes: 4914)
        review.inFlight = pending
        try disk.save([review])
        let cancelled = Job(id: waiting.id, audio: waiting.audio, assets: waiting.assets, status: .cancelled,
                            retryAllowed: false, resumeAllowed: true, newWorkAllowed: false,
                            mode: .live, provider: "OpenAI", reviewed: waiting.reviewed, revision: waiting.revision + 1,
                            requests: [], decisions: waiting.decisions, bytes: waiting.bytes,
                            originals: 0, audioBytes: waiting.audioBytes, usage: waiting.usage, message: "Cancelled")
        var held = true
        var actions = [Action]()
        let app = Curator(readConnection: { phone }, requestJob: { _, id, action in
            XCTAssertEqual(id, review.id)
            if let action {
                actions.append(action)
                return cancelled
            }
            if held { throw Failure.http(503) }
            return waiting
        })
        app.open(review.id)
        await app.task?.value
        XCTAssertTrue(app.serviceBlocked)
        XCTAssertEqual(try disk.load().first?.inFlight, pending)
        XCTAssertEqual(app.selected?.job?.picks, waiting.picks)
        XCTAssertTrue(app.selected?.permits(Action(action: "cancel")) == true)
        XCTAssertTrue(actions.isEmpty)
        held = false
        app.act(Action(action: "cancel"))
        await app.task?.value
        XCTAssertEqual(actions.map(\.action), ["cancel"])
        XCTAssertNil(app.selected?.inFlight)
        XCTAssertEqual(app.selected?.job?.status, .cancelled)
        XCTAssertEqual(app.selected?.job?.picks, waiting.picks)
    }


    @MainActor func testHostedDisconnectedAfterEvidencePostRequiresReconciliationAndFreshConsent() async throws {
        let endpoint = Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live)
        let phone = Connection(endpoint: endpoint, token: String(repeating: "z", count: 43), scope: UUID())
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        let assets = ["a001", "a002"].map {
            Asset(id: $0, kind: .photo, durationMs: 0, day: 0, minute: 80, available: true)
        }
        // No device photos, actual signal, network or provider. The injected
        // upload simulates a committed first POST whose response was lost.
        let catalog = Catalog(items: assets.map { LocalItem(asset: $0, file: $0.id + ".jpg") }, title: "Sample")
        let first = Request(id: "r001", asset: assets[0].id, kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        let second = Request(id: "r002", asset: assets[1].id, kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        let pick = Decision(asset: assets[0].id, event: "Park", scene: "Portrait",
                            reason: "Synthetic", pick: true, locked: false, evidence: [first.id],
                            startMs: 0, endMs: 0, quality: [])
        let usage = Job.Usage(input: 0, output: 0, usd: 0, elapsedMs: 0)
        var created: String?
        var posted = [String](), reads = [String](), sampled = [String]()
        var checks = 0
        func snapshot(_ id: String, acknowledged: Bool) -> Job {
            Job(id: id, audio: false, assets: assets, status: .waiting, retryAllowed: false,
                resumeAllowed: false, newWorkAllowed: false, mode: .live, provider: "OpenAI",
                reviewed: acknowledged ? 1 : 0, revision: acknowledged ? 2 : 1,
                requests: acknowledged ? [second] : [first], decisions: acknowledged ? [pick] : [],
                bytes: acknowledged ? 3 : 0, originals: 0, audioBytes: 0, usage: usage, message: "Synthetic")
        }
        let app = Curator(readConnection: { phone }, requestService: { _ in
            checks += 1
            return ServiceStatus(funding: .trial, ready: true, supportsBYOK: false, provider: "OpenAI")
        }, requestBudget: { _ in Budget.hosted(.init(policy: Budget.sponsoredPolicy, available: true)) },
            sampleEvidence: { _, request, _, _ in
                sampled.append(request.id)
                return (request, [Data([1, 2, 3])])
            }, uploadEvidence: { api, id, upload in
                XCTAssertEqual(api.token, phone.token)
                XCTAssertEqual(id, created)
                // Persist receipt before the ambiguous POST.
                XCTAssertEqual(try disk.load().first?.inFlight, Receipt(request: first, bytes: 3))
                posted.append(upload.request)
                throw Failure.disconnected
            }, createJob: { _, body in
                XCTAssertNil(created)
                created = body.id
                return snapshot(body.id, acknowledged: false)
            }, requestJob: { _, id, action in
                XCTAssertNil(action)
                XCTAssertEqual(id, created)
                reads.append(id)
                return snapshot(id, acknowledged: true)
            })
        app.refreshService()
        await app.task?.value
        try app.present(catalog)
        app.start(audio: false, allowAI: true)
        await app.task?.value
        let id = try XCTUnwrap(created)
        XCTAssertEqual(app.selected?.id, id)
        XCTAssertEqual(posted, [first.id])
        XCTAssertEqual(sampled, [first.id])
        XCTAssertTrue(reads.isEmpty)
        XCTAssertEqual(try disk.load().first?.inFlight, Receipt(request: first, bytes: 3))
        XCTAssertTrue(app.serviceBlocked)
        XCTAssertNil(app.connection?.budget)
        XCTAssertTrue(app.notice?.contains("No request is retried automatically") == true)
        // Explicit status refresh reconciles the admitted upload but sends nothing.
        app.refresh()
        await app.task?.value
        XCTAssertEqual(reads, [id])
        XCTAssertNil(app.selected?.inFlight)
        XCTAssertEqual(app.selected?.receipts[first.id], Receipt(request: first, bytes: 3))
        XCTAssertEqual(app.selected?.job?.picks, [pick])
        let before = checks
        app.refresh(continueWork: true)
        await app.task?.value
        XCTAssertGreaterThan(checks, before)
        XCTAssertEqual(app.sheet, .approve)
        XCTAssertEqual(app.returningID, id)
        XCTAssertEqual(posted, [first.id])
        XCTAssertEqual(sampled, [first.id])
        // Re-consent alone never resumes an interrupted transfer.
        app.start(audio: false, allowAI: true)
        XCTAssertNil(app.task)
        XCTAssertEqual(posted, [first.id])
        XCTAssertEqual(try disk.load().map(\.id), [id])
    }

    private func sample(_ key: String) throws -> Data {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "v1", withExtension: "json"))
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        return try JSONSerialization.data(withJSONObject: XCTUnwrap(object?[key]))
    }

    func testSharedWireAndScopedReview() throws {
        let create = try Wire.decode(Create.self, sample("create"))
        let job = try Wire.decode(Job.self, sample("job"))
        try job.validate(create, mode: .fixture, revision: 2)
        var observed = try XCTUnwrap(job.requests.first)
        observed.timesMs = [0, 966, 1966]
        let upload = Upload(observed: observed, data: [Data([1]), Data([2]), Data([3])])
        let expected = try JSONSerialization.jsonObject(with: sample("timedUpload")) as? NSDictionary
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(upload)) as? NSDictionary
        XCTAssertEqual(encoded, expected)
        var invalid = try XCTUnwrap(JSONSerialization.jsonObject(with: sample("job")) as? [String: Any])
        invalid["resumeAllowed"] = true
        let changed = try Wire.decode(Job.self, JSONSerialization.data(withJSONObject: invalid))
        XCTAssertThrowsError(try changed.validate(create, mode: .fixture, revision: 2))
        XCTAssertThrowsError(try job.validate(create, mode: .live, revision: 2))
        XCTAssertThrowsError(try job.validate(create, mode: .fixture, revision: 3))
        var mismatched = create
        mismatched.assets.removeLast()
        XCTAssertThrowsError(try job.validate(mismatched, mode: .fixture, revision: 2))
        var forged = job
        forged.status = .complete
        XCTAssertThrowsError(try forged.validate(create, mode: .fixture, revision: 2))
        XCTAssertEqual(try Wire.decode(Paired.self, sample("paired")).mode, .fixture)
        XCTAssertEqual(try Wire.decode(Action.self, sample("action")), Action(action: "lock", asset: "a001"))
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(create)) as? NSDictionary
        XCTAssertEqual(object, try JSONSerialization.jsonObject(with: sample("create")) as? NSDictionary)
    }

    func testRetryOnlyForUserConfirmedRevision() throws {
        let action = Action(action: "retry", revision: 7)
        try action.checkRevision(7)
        try Action(action: "finish", revision: 7).checkRevision(7)
        XCTAssertThrowsError(try Action(action: "finish", revision: 6).checkRevision(7))
        XCTAssertThrowsError(try action.checkRevision(8))
        XCTAssertThrowsError(try Action(action: "retry").checkRevision(7))
        XCTAssertThrowsError(try Action(action: "resume", revision: 7).checkRevision(7))
        let payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(action)) as? NSDictionary
        XCTAssertEqual(payload, ["action": "retry", "revision": 7])
    }

    func testScanIsStrictAndExpires() throws {
        var qr = try Wire.decode(Scan.self, sample("qr"))
        try qr.check(now: qr.expires - 1)
        XCTAssertThrowsError(try qr.check(now: qr.expires + 90))
        for invalid in ["http://localhost:8743", "https://user@localhost:8743", "https://localhost:8743/",
                        "https://localhost:443?x", "https://localhost:443#", "https://evil%2Elocal:443",
                        "https://localhost", "https://localhost:99999"] {
            var bad = qr
            bad.origin = invalid
            XCTAssertThrowsError(try bad.check(now: qr.expires - 1))
        }
        var extra = try XCTUnwrap(JSONSerialization.jsonObject(with: sample("qr")) as? [String: Any])
        extra["unexpected"] = "field"
        XCTAssertThrowsError(try Wire.decode(Scan.self, JSONSerialization.data(withJSONObject: extra)))
        qr.provider = "OpenAI"
        XCTAssertThrowsError(try qr.check(now: qr.expires - 1))
        qr.provider = "Offline replay"
        qr.pin = String(repeating: "G", count: 64)
        XCTAssertThrowsError(try qr.check(now: qr.expires - 1))
    }

    func testMotionRequiresOneSourceWithThreePresentationTimes() {
        var clip = Request(id: "clip", asset: "a006", kind: .clip, timesMs: [300, 500, 680],
                           startMs: 250, endMs: 700)
        XCTAssertTrue(clip.supports(start: 250, end: 700))
        XCTAssertFalse(clip.supports(start: 240, end: 700))
        XCTAssertFalse(clip.supports(start: 250, end: 680))
        clip.timesMs = [300, 300, 680]
        XCTAssertFalse(clip.supports(start: 250, end: 700))
    }

    func testOnlyBoundedRequestedEvidence() throws {
        for kind in [Request.Kind.preview, .frames, .clip] {
            XCTAssertEqual(kind.jpegByteLimit, 192 * 1024)
        }
        XCTAssertEqual(Request.Kind.detail.jpegByteLimit, 512 * 1024)
        XCTAssertEqual(Request.Kind.audio.jpegByteLimit, 0)
        let job = try Wire.decode(Job.self, sample("job"))
        let movie = job.assets[1]
        let photo = job.assets[0]
        var request = job.requests[0]
        try request.check(movie, audio: false)
        XCTAssertThrowsError(try request.check(photo, audio: false))
        for bad in [[0, 1], [0, 1, 1], [2, 0, 1], [-1, 1, 2], [1, 2, 2200], [1, 2, Int.max], Array(0...9)] {
            request.timesMs = bad
            XCTAssertThrowsError(try request.check(movie, audio: true))
        }
        request.kind = .clip
        request.timesMs = [20, 30, 40]
        request.startMs = 20
        request.endMs = 41
        try request.check(movie, audio: false)
        request.endMs = 40
        XCTAssertThrowsError(try request.check(movie, audio: true))
        request.kind = .audio
        request.timesMs = []
        XCTAssertThrowsError(try request.check(movie, audio: false))
        try request.check(movie, audio: true)
        request.endMs = Int.max
        XCTAssertThrowsError(try request.check(movie, audio: true))
        request = Request(id: "r", asset: photo.id, kind: .detail, timesMs: [], startMs: 0, endMs: 0)
        request.crop = [0, 0.1, 0.99, 0.9]
        try request.check(photo, audio: false)
        request.crop = [0.5, 0, 0.9, 0.9]
        XCTAssertThrowsError(try request.check(photo, audio: false))
    }

    func testLocalWeekendBoundariesAndPermissionStates() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let monday = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 9, hour: 1)))
        let weekend = WeekendRange.last(before: monday, calendar: calendar)
        XCTAssertEqual(calendar.component(.weekday, from: weekend.start), 7)
        XCTAssertEqual(calendar.component(.hour, from: weekend.start), 0)
        XCTAssertEqual(weekend.end.timeIntervalSince(weekend.start), 47 * 3600)
        XCTAssertTrue(weekend.includes(weekend.start))
        XCTAssertFalse(weekend.includes(weekend.end))
        let afterFall = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 11, day: 2)))
        let fall = WeekendRange.last(before: afterFall, calendar: calendar)
        XCTAssertEqual(fall.end.timeIntervalSince(fall.start), 49 * 3600)
        let early = fall.start.addingTimeInterval(25 * 3600 + 59 * 60)
        let late = early.addingTimeInterval(120)
        XCTAssertTrue(fall.includes(early) && fall.includes(late))
        XCTAssertEqual([early, late].map { 60 * calendar.component(.hour, from: $0) +
            calendar.component(.minute, from: $0) }, [119, 61])
        XCTAssertEqual(Access.photos(.authorized), .full)
        XCTAssertEqual(Access.photos(.limited), .limited)
        XCTAssertEqual(Access.photos(.denied), .blocked)
        XCTAssertEqual(Access.camera(.denied), .blocked)
        XCTAssertEqual(Access.camera(.notDetermined), .ask)
    }
}
