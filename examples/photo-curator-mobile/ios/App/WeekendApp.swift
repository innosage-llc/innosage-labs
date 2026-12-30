import SwiftUI
import PhotosUI
import VisionKit
import AVFoundation

@main
struct WeekendApp: App {
    @State private var app = Curator()
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            Group {
                if !app.loaded {
                    ContentUnavailableView {
                        Label("Library locked", systemImage: "lock")
                    } description: { Text("Unlock the phone to read your reviews.") }
                    actions: { Button("Try again") { app.foreground() } }
                } else if app.connection == nil {
                    PairingHome()
                } else {
                    NavigationStack(path: $app.path) {
                        LibraryHome()
                            .navigationDestination(for: String.self) { key in
                                if let review = app.selected {
                                    if review.id == key { ReviewScreen(review: review) }
                                    else { DetailScreen(review: review, id: key) }
                                }
                            }
                    }
                }
            }
            .sheet(item: $app.sheet) { sheet in
                NavigationStack {
                    Group {
                        switch sheet {
                        case .camera: CameraSheet()
                        case .invite: InviteSheet()
                        case .aiService: AIServiceSheet()
                        case .pairing: PairOffer()
                        case .dates: DateSelection()
                        case .selection: LocalSelection()
                        case .approve: Consent().id(app.offerRevision)
                        case .connection: ConnectionSheet()
                        case .output: Delivery()
                        case .reassess: Instruction()
                        }
                    }
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Close") { app.sheet = nil }
                        }
                    }
                    .navigationBarTitleDisplayMode(.inline)
                }
                .presentationBackground(Color(uiColor: .systemBackground))
                .presentationDetents(sheet == .pairing || sheet == .dates ? [.medium, .large] : [.large])
            }
            .sheet(item: $app.shared) { files in
                ActivityView(files: files)
                    .ignoresSafeArea()
                    .onDisappear { files.remove() }
            }
            .alert("Photo Curator", isPresented: Binding(get: { app.notice != nil },
                                                         set: { if !$0 { app.notice = nil } })) {
                Button("OK") { app.notice = nil }
            } message: { Text(app.notice ?? "") }
            .environment(app)
            .tint(.curator)
            .onChange(of: phase, initial: true) { _, phase in
                if phase == .active { app.foreground() }
                if phase == .background { app.background() }
            }
            .overlay { if phase != .active { Color(uiColor: .systemBackground).ignoresSafeArea() } }
        }
    }
}

extension Color {
    static let curator = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0.40, green: 0.88, blue: 0.75, alpha: 1) :
            UIColor(red: 0.08, green: 0.36, blue: 0.22, alpha: 1)
    })

    // Opaque semantic text avoids the system secondary/red colors dropping below
    // 4.5:1 on the card and tinted desk. Use light variants on dark surfaces.
    static let curatorSupportingText = Color(uiColor: UIColor { traits in
        UIColor(white: traits.userInterfaceStyle == .dark ? 0.76 : 0.34, alpha: 1)
    })
    static let curatorDestructiveText = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 1, green: 0.54, blue: 0.52, alpha: 1) :
            UIColor(red: 0.66, green: 0.11, blue: 0.17, alpha: 1)
    })

    // The accent is dark on light screens and mint on dark screens.
    static let curatorLabel = Color(uiColor: .systemBackground)

    static let deskBackground = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? .systemGroupedBackground :
            UIColor(red: 0.96, green: 0.974, blue: 0.965, alpha: 1)
    })
}

// Keep the destructive role; only specify the foreground for the action label.
struct DestructiveAction: View {
    let title: LocalizedStringKey
    let action: () -> Void

    init(_ title: LocalizedStringKey, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(role: .destructive, action: action) {
            Text(title).foregroundStyle(Color.curatorDestructiveText)
        }
    }
}

struct Primary: View {
    @Environment(\.isEnabled) private var enabled
    let title: String
    let icon: String
    let key: String
    let action: () -> Void

    init(_ title: String, _ icon: String, _ key: String, action: @escaping () -> Void) {
        self.title = title
        self.icon = icon
        self.key = key
        self.action = action
    }
    var body: some View {
        Button(action: action) {
            Label(title, systemImage: icon).font(.headline)
                .foregroundStyle(enabled ? Color.curatorLabel : Color(uiColor: .label))
                .frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .buttonBorderShape(.roundedRectangle(radius: 16))
        .accessibilityIdentifier(key)
    }
}

struct PairingHome: View {
    @Environment(Curator.self) private var app
    @State private var denied = Access.camera() == .blocked
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if !typeSize.isAccessibilitySize {
                    ZStack {
                        RoundedRectangle(cornerRadius: 28, style: .continuous)
                            .fill(LinearGradient(colors: [.curator.opacity(0.09), .orange.opacity(0.18)],
                                                 startPoint: .topLeading, endPoint: .bottomTrailing))
                        Image(systemName: "photo.stack.fill")
                            .font(.system(size: 85)).symbolRenderingMode(.palette)
                            .foregroundStyle(Color.curator, Color.orange).rotationEffect(.degrees(-7))
                    }
                    .frame(height: 156)
                    .accessibilityHidden(true)
                }
                Text("Photo Curator").font(.system(.largeTitle, design: .serif).bold())
                if !Fixture.active || Fixture.hosted {
                    Text(Endpoint.hostedOrigin == nil
                         ? "Choose photos, compare the picks and share your favorites."
                         : "Choose photos, compare the picks and share your favorites. InnoSage covers the AI review.")
                    Primary("Continue with InnoSage", "cloud", "hostedWelcome") { app.sheet = .invite }
                        .disabled(app.busy || Endpoint.hostedOrigin == nil)
                    Text(Endpoint.hostedOrigin == nil
                         ? "Private beta is not configured in this build."
                         : "Use the private invitation you received. Photos stay local until you approve a review.")
                        .font(.subheadline).foregroundStyle(Color.curatorSupportingText)
                }
                if Endpoint.hostedOrigin == nil || (Fixture.active && !Fixture.hosted) {
                    selfHost
                } else if app.busy {
                    ProgressView("Accepting invitation…")
                }
            }
            .frame(maxWidth: 500)
            .padding(24)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            denied = Access.camera() == .blocked
        }
    }

    @ViewBuilder private var selfHost: some View {
        Text(Fixture.active ? "Connect your Mac" : "Use my own server").font(.title2.bold())
        Text("On the same Wi-Fi, open Show Pairing Code on your Mac. Scan within five minutes. You’ll choose what to send before each review.")
            .foregroundStyle(.primary.opacity(0.78))
        if app.busy { ProgressView("Pairing securely…") }
        else if Fixture.active {
            #if DEBUG && targetEnvironment(simulator)
            Primary("Use simulator code", "qrcode", "scanFixture") {
                let url = Fixture.root.appending(path: "pair.json")
                guard let bytes = try? Data(contentsOf: url) else {
                    app.notice = "Get a fresh code from your fixture server."
                    return
                }
                try? FileManager.default.removeItem(at: url)
                app.scanCode(bytes)
            }
            #endif
        } else if denied {
            Text("Camera access is off. Use Paste or allow Camera in Settings.")
            SettingsLink()
        } else {
            Primary("Scan pairing code", "qrcode.viewfinder", "scan") {
                Task {
                    let camera = await AVCaptureDevice.requestAccess(for: .video)
                    denied = !camera
                    if camera { app.sheet = .camera }
                }
            }
        }
        if !app.busy && !Fixture.active {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
            layout {
                PasteButton(payloadType: String.self) { values in
                    if let code = values.first { app.scanCode(Data(code.utf8)) }
                }
                .accessibilityIdentifier("pastePairing")
                .accessibilityLabel("Paste pairing code")
                Text("Paste activates when you copy the code as text. Use Universal Clipboard on your own Mac and iPhone.")
                    .font(.subheadline).foregroundStyle(.primary.opacity(0.78))
                    .accessibilityIdentifier("clipboardHelp")
            }
        }
    }
}

struct SettingsLink: View {
    var body: some View {
        Link("Open Settings", destination: URL(string: UIApplication.openSettingsURLString)!)
            .frame(minHeight: 44)
    }
}

struct CameraSheet: View {
    @Environment(Curator.self) private var app
    var body: some View {
        Group {
            if Access.camera() == .full && DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                Scanner { data in
                    if let data { app.scanCode(data) }
                    else {
                        app.sheet = nil
                        app.notice = "Camera unavailable. Close other camera apps and try again."
                    }
                }
            } else {
                ContentUnavailableView("Camera unavailable", systemImage: "camera",
                                       description: Text("Check camera access on a compatible iPhone."))
            }
        }
        .navigationTitle("Scan the server code")
    }
}

private struct Scanner: UIViewControllerRepresentable {
    let completion: (Data?) -> Void
    func makeCoordinator() -> Delegate { Delegate(completion: completion) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                recognizesMultipleItems: false)
        scanner.delegate = context.coordinator
        Task { @MainActor in
            do { try scanner.startScanning() } catch { completion(nil) }
        }
        return scanner
    }
    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Delegate) {
        controller.stopScanning()
    }
    final class Delegate: NSObject, DataScannerViewControllerDelegate {
        let completion: (Data?) -> Void
        var sent = false
        init(completion: @escaping (Data?) -> Void) { self.completion = completion }
        func dataScanner(_ scanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            guard !sent, case let .barcode(code) = addedItems.first, let payload = code.payloadStringValue else { return }
            sent = true
            scanner.stopScanning()
            completion(Data(payload.utf8))
        }
    }
}

struct Destination: View {
    let endpoint: Endpoint
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(Fixture.hosted ? "Hosted simulation · Local fixtures" : Fixture.active ? "Demo Mac" : endpoint.hosted ? "InnoSage private beta · " + endpoint.origin : endpoint.origin, systemImage: "lock.shield").font(.headline)
                .fixedSize(horizontal: false, vertical: true)
            Text(endpoint.mode == .fixture ? "Offline replay · Scripted choices" :
                 endpoint.hosted ? "OpenAI · Paid by InnoSage" : "OpenAI · Live review may incur charges")
                .foregroundStyle(.primary.opacity(0.78))
        }
    }
}

struct PairOffer: View {
    @Environment(Curator.self) private var app
    var body: some View {
        if let scan = app.scan {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Destination(endpoint: scan.endpoint)
                    Text(Fixture.active
                         ? "This test code connects only to the local simulator service. Pairing sends no photos or videos."
                         : "Check the address on your Mac. Allow Local Network to connect. Pairing sends no photos or videos.")
                    Primary("Pair with Mac", "link", "approveHost") { app.pair() }
                }.padding()
            }
            .navigationTitle("Check the destination")
        }
    }
}

struct LibraryHome: View {
    @Environment(Curator.self) private var app
    @State private var choosing = false
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if let connection = app.connection { Destination(endpoint: connection.endpoint) }
                if !Fixture.active && app.access == .blocked {
                    Text("Photos access is off. Allow access to find local photos and videos.")
                    SettingsLink()
                } else {
                    if !Fixture.active && app.access == .limited {
                        Text("Only the items you’ve allowed are visible.")
                        Button("Manage selected photos") { choosing = true }.frame(minHeight: 44)
                    }
                    Primary(app.connection?.endpoint.hosted == true ? "Choose from last weekend" : "Curate Last Weekend", "calendar", "lastWeekend") { app.prepare(.last()) }
                        .disabled(app.serviceBlocked)
                    if app.serviceBlocked {
                        Text("AI is unavailable. Saved picks remain available.")
                        Button("Check AI service") { app.sheet = .aiService }.frame(minHeight: 44)
                    }
                    if !Fixture.active {
                        Button("Choose dates") { app.sheet = .dates }.disabled(app.serviceBlocked)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                }
                if app.busy && app.active == nil { ProgressView("Working locally…") }
                Text("Saved reviews").font(.title2.bold()).padding(.top, 10)
                if app.reviews.isEmpty {
                    Text(Fixture.active ? "The Sunny Park sample is ready for a test run." :
                            "Reviews saved here keep your choices and link back to the originals in Photos.")
                        .foregroundStyle(Color.curatorSupportingText)
                }
                ForEach(app.reviews) { review in
                    Button { app.open(review.id) } label: {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 3) {
                                let picks = review.job?.picks.compactMap { review.catalog[$0.id] } ?? []
                                ForEach(Array((picks.isEmpty ? review.catalog.items : picks).prefix(3))) { item in
                                    Thumbnail(item: item)
                                }
                            }.clipShape(RoundedRectangle(cornerRadius: 14))
                            Text(review.catalog.title).font(.headline)
                            Text("\(review.job?.reviewed ?? 0) of \(review.catalog.items.count) reviewed · \(review.job?.status.rawValue ?? "interrupted")")
                                .font(.subheadline).foregroundStyle(Color.curatorSupportingText)
                            if review.canContinue || review.job == nil {
                                Label("Open to continue", systemImage: "arrow.right").font(.subheadline.weight(.medium))
                            }
                        }
                    }.buttonStyle(.plain)
                        .accessibilityIdentifier(review.id == app.reviews.first?.id ? "openLatest" : "openReview")
                }
            }
            .disabled(app.busy)
            .padding()
        }
        .navigationTitle("Weekends")
        .toolbar {
            Button("Connection", systemImage: "server.rack") { app.sheet = .connection }
                .accessibilityIdentifier("connection")
        }
        .sheet(isPresented: $choosing) { LimitedLibrary() }
    }
}

private struct LimitedLibrary: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    func makeUIViewController(context: Context) -> UIViewController {
        let host = UIViewController()
        DispatchQueue.main.async {
            PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: host) { _ in dismiss() }
        }
        return host
    }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

struct LocalSelection: View {
    @Environment(Curator.self) private var app
    @State private var selected = Set<String>()

    var body: some View {
        if let catalog = app.offer {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(catalog.title).font(.headline)
                    Text("Choose the items to review. Nothing leaves this iPhone until you give permission.")
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 94), spacing: 6)], spacing: 6) {
                        ForEach(catalog.items) { item in
                            let chosen = selected.contains(item.id)
                            Button {
                                if chosen { selected.remove(item.id) } else { selected.insert(item.id) }
                            } label: {
                                Thumbnail(item: item, edge: 240)
                                    .overlay(alignment: .bottomTrailing) {
                                        Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                                            .font(.title2).foregroundStyle(.white, Color.curator)
                                            .background(.black.opacity(0.5), in: Circle()).padding(6)
                                    }
                            }
                            .buttonStyle(.plain).disabled(!item.asset.available)
                            .accessibilityLabel("\(item.asset.kind.label) \(item.id) at \(item.asset.time)")
                            .accessibilityAddTraits(chosen ? .isSelected : [])
                            .accessibilityIdentifier("choose-\(item.id)")
                        }
                    }
                }.padding()
            }
            .safeAreaInset(edge: .bottom) {
                Primary("Review selection (\(selected.count))", "arrow.right", "confirmSelection") {
                    app.choose(selected)
                }.disabled(selected.isEmpty).padding().background(.bar)
            }
            .navigationTitle("Choose local photos")
        }
    }
}

struct DateSelection: View {
    @Environment(Curator.self) private var app
    @State private var from = WeekendRange.last().start
    @State private var through = WeekendRange.last().lastDay
    var body: some View {
        Form {
            DatePicker("From", selection: $from, in: ...Date(), displayedComponents: .date)
            DatePicker("Through", selection: $through, in: from...Date(), displayedComponents: .date)
            Text("Up to 31 days and 128 visible items. Dates use this phone’s local time.")
            Button("Find local media") { app.prepare(WeekendRange(from: from, through: through)) }
        }
        .onChange(of: from) { _, value in if value > through { through = value } }
        .navigationTitle("Choose dates")
    }
}

struct AudioPermission: View {
    let mode: Mode
    @Binding var allowed: Bool
    var identifier = "audioOptIn"
    var recipient = "your Mac"

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            let explanation = mode == .live
                ? "If you allow it, \(recipient) gets up to 6 seconds of playable audio per request. OpenAI gets measured sound levels only."
                : "If you allow it, \(recipient) gets up to 6 seconds of playable audio per request. No audio or levels go to OpenAI."
            Text(explanation)
                .fixedSize(horizontal: false, vertical: true)
                .font(.subheadline)
                .accessibilityIdentifier("audioRecipient")
            Toggle("Send audio to \(recipient)", isOn: $allowed)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHint(explanation)
                .accessibilityIdentifier(identifier)
        }
    }
}

struct Consent: View {
    @Environment(Curator.self) private var app
    @State private var audio = false
    @State private var allowAI = false

    private func price(_ cents: Int) -> String {
        (Double(cents) / 100).formatted(.currency(code: "USD"))
    }

    var body: some View {
        if let offer = app.offer, let endpoint = app.connection?.endpoint {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Destination(endpoint: endpoint)
                    Text("\(offer.title) · \(offer.items.count) items").font(.headline)
                    let returning = app.returningID != nil
                    let previousAudio = returning && app.selected?.approvedAudio == true
                    let hasJob = returning && app.selected?.job != nil
                    if returning {
                        Text("Review permission again before continuing. After you allow access, choose an action in your saved review.")
                    }
                    if let message = app.offerWarning, !app.blockedByBalance {
                        Text(message).font(.subheadline.weight(.medium))
                    }
                    let missing = offer.items.filter { !$0.asset.available }.count
                    if missing > 0 { Text("\(missing) unavailable locally. These will show as gaps.") }
                    Text("Send relative times, media types, durations, small previews and sampled frames to \(endpoint.destination). Originals stay in Photos.")
                    if endpoint.hosted || !offer.isFixture { Text("You approve closer photo details separately. Temporary samples on the selected server expire within 30 minutes.") }
                    if endpoint.mode == .live, let budget = app.connection?.budget {
                        Text("OpenAI · GPT-6 Luna Medium").font(.headline)
                        Text(app.fundingLabel).font(.subheadline.weight(.semibold))
                        Text(endpoint.hosted
                             ? "InnoSage’s private beta server forwards visual samples, review context and your instructions to OpenAI for this review. Faces and text may be visible."
                             : "The selected server forwards visual samples, review context and your instructions to OpenAI. Faces and text may be visible.")
                        Text("OpenAI applies the project’s data policy. Default abuse-monitoring logs may retain content for up to 30 days. Turning storage off is not zero retention.").font(.footnote)
                        if !endpoint.hosted && app.serviceStatus?.funding == .byok {
                            Text("Your OpenAI project’s policy and charges apply. The app’s review limits still apply.").font(.footnote)
                        }
                        if let budget = budget.local {
                            Text("Local service limits (estimated USD) · \(price(budget.jobCents)) per review and \(price(budget.totalCents)) for this service. Each request to OpenAI holds \(price(budget.holdCents)) until usage is known. These limits are not a provider invoice.")
                                .font(.subheadline)
                            if app.blockedByBalance {
                                Text("Only \(price(budget.remainingCents)) available. Each request needs \(price(budget.holdCents)). If another review is running, check again when it finishes.")
                                    .font(.subheadline.weight(.semibold))
                                    .accessibilityIdentifier("insufficientCredit")
                                Button("Check balance again") { app.refreshOffer() }
                                    .disabled(app.busy).frame(minHeight: 44)
                                    .accessibilityIdentifier("checkBalance")
                            }
                        } else if app.blockedByBalance {
                            Text("AI is paused. Your saved choices remain available.")
                            Button("Check again") { app.refreshOffer() }.disabled(app.busy)
                        }
                        Toggle("Allow OpenAI to review this selection", isOn: $allowAI)
                            .accessibilityIdentifier("allowAI")
                    }
                    if !returning || previousAudio {
                        AudioPermission(mode: endpoint.mode, allowed: $audio, recipient: endpoint.destination)
                    }
                    if previousAudio && !hasJob {
                        Text("Leave audio off to continue without sound. No audio will be sent.")
                            .font(.subheadline)
                    }
                    if previousAudio, app.selected?.job?.audio == true {
                        Button(endpoint.hosted ? "Turn off audio on server" : "Turn off audio on Mac") {
                            app.sheet = nil
                            app.act(Action(action: "audio", enabled: false))
                        }.frame(minHeight: 44)
                    }
                    Primary(returning ? "Allow for this review" : "Allow & start", "sparkle.magnifyingglass", "startReview") {
                        app.start(audio: audio, allowAI: allowAI)
                    }
                    .disabled(app.busy || app.blockedByBalance || app.serviceBlocked || (endpoint.mode == .live && !allowAI)
                              || (hasJob && previousAudio && !audio))
                    Button("Cancel") { app.sheet = nil }
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .accessibilityIdentifier("declineReview")
                }.padding()
            }
            .navigationTitle("Review permission")
        }
    }
}

struct ConnectionSheet: View {
    @Environment(Curator.self) private var app
    @State private var confirm = false
    @State private var forgetting = false
    var body: some View {
        if let endpoint = app.connection?.endpoint {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Destination(endpoint: endpoint)
                    if endpoint.mode == .live {
                        Button("AI Service", systemImage: "sparkles") { app.sheet = .aiService }
                            .accessibilityIdentifier("aiService")
                    }
                    Text("Revoking deletes all this phone’s reviews from the server and clears the local library. Export decisions first.")
                    DestructiveAction("Revoke connection") { confirm = true }.frame(minHeight: 44)
                        .accessibilityIdentifier("revoke")
                        .confirmationDialog("Revoke and delete all reviews on this device and server?", isPresented: $confirm, titleVisibility: .visible) {
                            Button("Revoke and clear", role: .destructive) { app.revoke() }
                                .accessibilityIdentifier("confirmRevoke")
                        }
                    Text("Server unreachable or certificate changed? You can forget the connection locally. The server will still hold your pairing and reviews.")
                        .font(.footnote).foregroundStyle(Color.curatorSupportingText)
                    DestructiveAction("Forget on this phone only") { forgetting = true }.frame(minHeight: 44)
                        .confirmationDialog("Clear this phone’s library and pairing without revoking server access?",
                                            isPresented: $forgetting, titleVisibility: .visible) {
                            Button("Forget locally", role: .destructive) { app.forget() }
                        }
                }.padding()
            }
            .navigationTitle("Connection")
        }
    }
}


struct InviteSheet: View {
    @Environment(Curator.self) private var app
    @State private var code = ""
    @FocusState private var editingCode: Bool
    var body: some View {
        Form {
            Text("InnoSage private beta").font(.title2.bold())
            SecureField("Private invite", text: $code)
                .textContentType(.none).autocorrectionDisabled().textInputAutocapitalization(.never)
                .focused($editingCode)
                .submitLabel(.done)
                .onSubmit { editingCode = false }
                .accessibilityIdentifier("inviteCode")
            Text("Paste your one-time code or invitation link. Accepting sends no photos and starts no review.")
                .font(.subheadline)
            Primary("Accept invite", "link", "claimInvite") {
                let submitted = code
                code = ""
                app.claimInvite(submitted)
            }.disabled(app.busy || Endpoint.hostedOrigin == nil || (try? Endpoint.inviteCode(code)) == nil)
            Text("If acceptance is interrupted, ask the beta operator to revoke any lost connection and issue a new invite. It is never retried automatically.")
                .font(.footnote)
        }
        .scrollDismissesKeyboard(.immediately)
        .navigationTitle("Private invitation")
        .onDisappear { code = "" }
    }
}

struct AIServiceSheet: View {
    @Environment(Curator.self) private var app
    @State private var key = ""
    @State private var confirmRemove = false
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let endpoint = app.connection?.endpoint {
                    Destination(endpoint: endpoint)
                    if endpoint.hosted {
                        Text("InnoSage covers the AI review").font(.headline)
                        if app.serviceChecked, let status = app.serviceStatus {
                            Text(status.ready ? "Configured. Provider access is checked only during an approved review." : "AI is disabled or not configured.")
                        } else {
                            Text("Service status unavailable. Refresh before starting a review.")
                        }
                        Text("When you approve a review, the private beta server sends visual samples, review context and your instructions to OpenAI. Audio is optional and OpenAI receives measured sound levels only.")
                            .font(.footnote)
                        Text("If the service is unavailable, new AI work stops. You can still view saved picks or request withdrawal and deletion when the server is reachable.")
                            .font(.footnote)
                    } else if let status = app.serviceStatus {
                        Text(status.funding.label).font(.headline)
                        Text(!app.serviceChecked ? "AI limits or service status are not confirmed. Refresh before starting a review." : status.ready ? "Configured. Provider access is checked only during an approved review." : "AI is disabled or not configured.")
                        if status.supportsBYOK {
                            if app.reviews.isEmpty {
                                SecureField("Your OpenAI API key", text: $key)
                                    .textContentType(.none).autocorrectionDisabled().textInputAutocapitalization(.never)
                                    .accessibilityIdentifier("ownKey")
                                Text("The selected server receives this key once over its authenticated connection. It stores the key securely. The iPhone does not save it. Your own project bears AI charges, subject to the local service limits.")
                                    .font(.footnote)
                                Primary("Save own key", "key", "saveOwnKey") {
                                    let submitted = key
                                    key = ""
                                    app.changeService(key: submitted)
                                }.disabled(app.busy || !Wire.ownKey(key))
                                Button("Use server owner’s key") {
                                    key = ""
                                    app.changeService(funding: .owner)
                                }.disabled(app.busy)
                            } else {
                                Text("Export and delete retained reviews before changing funding or replacing a key.")
                            }
                            if status.funding == .byok {
                                DestructiveAction("Remove my key and disable AI") { confirmRemove = true }
                                    .confirmationDialog("Remove key and stop future AI work? Already sent requests cannot be recalled.",
                                                        isPresented: $confirmRemove, titleVisibility: .visible) {
                                        Button("Remove and disable", role: .destructive) {
                                            key = ""
                                            app.changeService(remove: true)
                                        }
                                    }
                            }
                        } else { Text("This server does not support entering your own API key.") }
                    } else if app.serviceChecked {
                        Text("This server does not expose AI service settings. It uses the existing owner-managed connection.")
                    } else {
                        Text("Service status unavailable. Check the connection.")
                    }
                    Button("Refresh service") { app.refreshService() }.disabled(app.busy)
                    if let terms = app.connection?.budget?.local {
                        Text("Local service limits (estimated USD): \(Double(terms.jobCents)/100, format: .currency(code: "USD")) per review · \(Double(terms.remainingCents)/100, format: .currency(code: "USD")) remaining. Not a provider invoice.")
                    }
                    if app.busy { ProgressView() }
                }
            }.padding()
        }
        .navigationTitle("AI Service")
        .task { app.refreshService() }
        .onDisappear { key = "" }
    }
}
