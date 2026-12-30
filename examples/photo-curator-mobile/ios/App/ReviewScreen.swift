import SwiftUI
import AVKit

struct Thumbnail: View {
    @Environment(Curator.self) private var app
    let item: LocalItem
    var edge = 480
    var fit = false
    @State private var image: CGImage?
    @State private var missing = false
    var body: some View {
        Rectangle()
            .fill(.quaternary)
            .aspectRatio(fit ? 4/3 : 1, contentMode: .fit)
            .overlay {
                if let image {
                    Image(decorative: image, scale: 1).resizable().aspectRatio(contentMode: fit ? .fit : .fill)
                        .accessibilityHidden(true)
                } else if missing || !item.asset.available {
                    Label("Missing", systemImage: "icloud.slash")
                        .font(.caption).foregroundStyle(Color.curatorSupportingText)
                } else { ProgressView() }
            }
            .clipped()
            .contentShape(Rectangle())
            .task(id: "\(item.id)-\(item.asset.available)-\(app.sceneActive)") {
                image = nil
                guard app.sceneActive, item.asset.available else { return }
                do {
                    image = try await app.media.thumbnail(item, edge: edge)
                    missing = false
                } catch { missing = true }
            }
    }
}

/// The stack follows pending requests. Counts advance only with receipts or decisions.
private struct ReviewProgress: View {
    let review: Review
    let job: Job
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var showingSteps = true

    private var waiting: [LocalItem] {
        let ids = Set(job.requests.map(\.asset))
        return review.catalog.items.filter { ids.contains($0.id) }
    }

    var body: some View {
        let queue = waiting
        let events = Set(job.decisions.map(\.event)).count
        let moving = active && !reduced
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                ZStack {
                    if queue.isEmpty {
                        Image(systemName: "photo.stack").font(.title)
                    } else {
                        ForEach(Array(queue.prefix(3).reversed())) { item in
                            Thumbnail(item: item, edge: 220, fit: true)
                                .frame(width: 63)
                                .clipShape(RoundedRectangle(cornerRadius: 5))
                                .padding(2).background(.background, in: RoundedRectangle(cornerRadius: 6))
                                .rotationEffect(.degrees(item.id == queue.first?.id ? -6 : 6))
                                .transition(.opacity)
                        }
                    }
                }.frame(width: 72, height: 62)
                    .animation(reduced ? nil : .easeOut(duration: 0.35), value: queue.map(\.id))
                connector(moving)
                Image(systemName: "viewfinder.circle.fill")
                    .font(.system(size: 46))
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(Color.curatorLabel, Color.curator)
                    .symbolEffect(.pulse, options: .repeating, isActive: moving)
                connector(moving)
                ZStack {
                    Image(systemName: "folder.fill").font(.system(size: 51))
                        .foregroundStyle(Color.curator.opacity(0.14))
                    if let id = job.picks.last?.id, let item = review.catalog[id] {
                        Thumbnail(item: item, edge: 180, fit: true)
                            .frame(width: 52).clipShape(RoundedRectangle(cornerRadius: 5))
                    }
                }.frame(width: 66)
            }.accessibilityHidden(true)
            if !queue.isEmpty {
                HStack(spacing: 3) {
                    ForEach(queue.prefix(8)) { item in
                        Thumbnail(item: item, edge: 130, fit: true)
                            .frame(maxWidth: 68).clipShape(RoundedRectangle(cornerRadius: 4))
                    }
                }.accessibilityHidden(true)
            }
            DisclosureGroup(isExpanded: $showingSteps) {
                VStack(alignment: .leading, spacing: 6) {
                    Label(job.assets.count == 1 ? "1 item in scope" : "\(job.assets.count) items in scope",
                          systemImage: "checkmark.circle.fill")
                    Label(review.receipts.count == 1 ? "1 upload confirmed" : "\(review.receipts.count) uploads confirmed",
                          systemImage: "arrow.up.circle")
                    Label("\(job.reviewed) reviewed · \(events) \(events == 1 ? "event" : "events")",
                          systemImage: "rectangle.stack")
                }.frame(maxWidth: .infinity, alignment: .leading).font(.subheadline)
            } label: {
                Text("Review progress").font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            }
        }
        .padding(10)
        .background(LinearGradient(colors: [Color.curator.opacity(0.09), .orange.opacity(0.08)],
                                   startPoint: .topLeading, endPoint: .bottomTrailing),
                    in: RoundedRectangle(cornerRadius: 12))
    }

    private func connector(_ moving: Bool) -> some View {
        Image(systemName: "chevron.forward.2").font(.caption.bold()).foregroundStyle(.orange)
            .symbolEffect(.variableColor.iterative, options: .repeating, isActive: moving)
            .frame(maxWidth: .infinity)
    }
}

private struct Playback: Identifiable {
    let id: String
    let movie: Movie
    let player: AVPlayer
    init(movie: Movie, pick: Decision) {
        id = pick.id
        self.movie = movie
        let item = AVPlayerItem(asset: movie.asset)
        if pick.endMs > 0 {
            item.forwardPlaybackEndTime = .ms(pick.endMs)
            item.reversePlaybackEndTime = .ms(pick.startMs)
        }
        player = AVPlayer(playerItem: item)
        player.seek(to: .ms(pick.startMs), toleranceBefore: .zero, toleranceAfter: .zero)
    }
}

private struct Play: View {
    @Environment(Curator.self) private var app
    let item: LocalItem
    let pick: Decision
    let key: String
    @State private var playback: Playback?
    @State private var loading = false
    var body: some View {
        Button {
            loading = true
            Task {
                defer { loading = false }
                do {
                    let movie = try await app.media.movie(item)
                    playback = Playback(movie: movie, pick: pick)
                } catch { app.notice = Failure.unavailable.localizedDescription }
            }
        } label: {
            Label(item.asset.kind == .live ? "Play Live Photo" : "Play · \(pick.range)", systemImage: "play.fill")
                .frame(minHeight: 44)
        }
        .disabled(loading)
        .accessibilityIdentifier(key)
        .sheet(item: $playback) { current in
            NavigationStack {
                VideoPlayer(player: current.player)
                    .accessibilityIdentifier("player")
                    .onAppear { current.player.play() }
                    .onDisappear { current.player.pause() }
                    .navigationTitle(item.asset.kind == .live ? "Live Photo" : pick.range)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        Button("Done") { playback = nil }.accessibilityIdentifier("closePlayer")
                    }
            }
        }
    }
}

struct ReviewScreen: View {
    @Environment(Curator.self) private var app
    let review: Review
    @State private var library = false
    @State private var selection = Set<String>()
    @State private var showAudit = false
    @State private var verification = false
    @State private var deleting = false
    @State private var cancelling = false
    @State private var retryRevision: Int?
    @State private var finishRevision: Int?
    @State private var enabling = false
    @State private var enableAfterDismissal = false
    @State private var expanded = false
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let job = review.job {
                    if !library || review.needsLibraryStatus {
                        progress(job)
                        controls(job)
                    }
                    if !job.decisions.isEmpty {
                        Workbench(review: review, job: job, library: $library, selection: $selection)
                    }
                    if !job.gaps.isEmpty {
                        Text("Not reviewed · \(job.gaps.count)").font(.headline)
                        ForEach(job.gaps) { source in
                            HStack {
                                Label("\(source.kind.label) · \(source.time)", systemImage: source.kind.icon)
                                Spacer()
                                if !source.available && review.canStartWork {
                                    Button("Check again") { app.act(Action(action: "available", asset: source.id)) }
                                        .disabled(app.busy)
                                } else if !source.available {
                                    Text("Unavailable")
                                } else if source.durationMs < 3 && source.kind != .photo {
                                    Text("Too short")
                                } else {
                                    Text(review.canCorrect ? "Unreviewed" : "Pending")
                                }
                            }
                            .font(.subheadline)
                            if !source.available && review.canStartWork {
                                Text("Open this item in Photos or restore access, then check again.")
                                    .font(.footnote).foregroundStyle(Color.curatorSupportingText)
                            }
                        }
                    }

                } else {
                    if app.busy {
                        ProgressView("Connecting to your server…").padding()
                    } else {
                        Text("The review was interrupted before the server replied. Check for the existing review first.")
                    }
                    if review.approvedAudio {
                        Button("Turn off audio before continuing") { app.withdrawBeforeCreation() }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("withdrawUnconfirmed")
                    } else if review.withdrawalPending {
                        Label("Audio off on this phone", systemImage: "speaker.slash")
                    }
                    if app.busy {
                        Button("Pause transfer", systemImage: "pause") { app.pause() }.frame(minHeight: 44)
                    } else {
                        Primary("Check & continue", "arrow.clockwise", "retryCreate") {
                            app.refresh(continueWork: true, recreate: true)
                        }
                    }
                }
                Button("Refresh from server", systemImage: "arrow.clockwise") { app.refresh() }
                    .disabled(app.busy).frame(minHeight: 44).accessibilityIdentifier("refresh")
                DestructiveAction("Delete review") { deleting = true }.frame(minHeight: 44)
                    .accessibilityIdentifier("deleteReview")
            }
            .padding(12)
        }
        .id(library)
        .background(Color.deskBackground)
        .navigationTitle(review.catalog.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let job = review.job {
                Button(Endpoint.internalBuild ? "Transfer details" : "Sound & transfer", systemImage: Endpoint.internalBuild ? "info.circle" : review.approvedAudio ? "speaker.wave.2" : "speaker.slash") {
                    showAudit = true
                }.accessibilityIdentifier("sound")
                if !Endpoint.internalBuild && review.canReassess {
                    Button("Feedback", systemImage: "text.bubble") { app.sheet = .reassess }
                        .disabled(app.busy).accessibilityIdentifier("reassess")
                }
                if !job.decisions.isEmpty {
                    Button("Export", systemImage: "square.and.arrow.up") { output() }
                        .disabled(app.busy).accessibilityIdentifier("output")
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let job = review.job, !job.decisions.isEmpty {
                HStack {
                    if library || !size.isAccessibilitySize {
                        Button { library = false } label: {
                            if size.isAccessibilitySize {
                                Image(systemName: "chevron.left").accessibilityLabel("Back to review")
                            } else {
                                Label("Curate", systemImage: "rectangle.grid.2x2")
                            }
                        }
                        .frame(minWidth: 44, minHeight: 44).accessibilityIdentifier("curate")
                        Spacer(minLength: 8)
                    }
                    if library {
                        let title = selection.isEmpty ? "Export all \(job.picks.count)" : "Export \(selection.count) selected"
                        Button(size.isAccessibilitySize ? "Export" : title) { output() }
                            .buttonStyle(.borderedProminent).foregroundStyle(Color.curatorLabel)
                            .disabled(app.busy)
                            .accessibilityLabel(title)
                            .accessibilityIdentifier("exportSelection")
                    } else {
                        let title = "Curated library · \(job.picks.count)"
                        Button(size.isAccessibilitySize ? "View picks" : title) { library = true }
                            .buttonStyle(.borderedProminent).foregroundStyle(Color.curatorLabel)
                            .accessibilityLabel(size.isAccessibilitySize ? "View picks · \(job.picks.count)" : title)
                            .accessibilityIdentifier("curated")
                    }
                }
                .font(.subheadline.weight(.semibold)).controlSize(.large)
                .padding(.horizontal, 14).padding(.vertical, 5).background(.regularMaterial)
            }
        }
        .sheet(isPresented: $showAudit, onDismiss: {
            // Live opt-in may need the current AI disclosure. Let the audit
            // sheet close before presenting that separate decision.
            guard enableAfterDismissal else { return }
            enableAfterDismissal = false
            if app.sceneActive && app.selected?.id == review.id {
                app.act(Action(action: "audio", enabled: true))
            }
        }) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if let job = review.job { audit(job) }
                    }.padding()
                }
                .navigationTitle(Endpoint.internalBuild ? "Transfer details" : "Sound & transfer")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    Button("Done") { showAudit = false }.accessibilityIdentifier("closeSound")
                }
                .confirmationDialog("Send up to six seconds of audio per request to your selected server?", isPresented: $enabling,
                                    titleVisibility: .visible) {
                    Button("Allow audio") {
                        if review.job?.mode == .live {
                            enableAfterDismissal = true
                            showAudit = false
                        } else {
                            app.act(Action(action: "audio", enabled: true))
                        }
                    }.accessibilityIdentifier("allowAudio")
                }
            }
        }
        .confirmationDialog("Remove decisions and temporary evidence from this server and phone?",
                            isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete review", role: .destructive) { app.delete() }.accessibilityIdentifier("confirmDelete")
        }
        .confirmationDialog("Cancel this run and clear temporary evidence?", isPresented: $cancelling,
                            titleVisibility: .visible) {
            Button("Cancel review", role: .destructive) { app.act(Action(action: "cancel")) }
                .accessibilityIdentifier("confirmCancel")
        }
        .confirmationDialog("Retry may start another paid review.", isPresented: Binding(
            get: { retryRevision != nil }, set: { if !$0 { retryRevision = nil } }
        ), titleVisibility: .visible, presenting: retryRevision) { revision in
            Button("Retry now") { app.act(Action(action: "retry", revision: revision)) }
        }
    }

    private func output() {
        app.exportIDs = library && !selection.isEmpty ? selection : nil
        app.sheet = .output
    }

    @ViewBuilder private func progress(_ job: Job) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            let pending = !review.pendingDetails.isEmpty
            let title = job.status == .complete ? (job.mode == .live ? "Review complete" : "Verification complete") :
                job.status == .partial ? "Needs review" : pending ? "Review detail requests" :
                job.status == .waiting ? (app.busy && !review.withdrawalPending ? "Preparing previews" : "Transfer paused") :
                job.status == .reviewing ? "Analyzing" : job.status.rawValue.capitalized
            let heading = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
            heading {
                Text(title).font(.headline).accessibilityIdentifier(job.status.rawValue)
                if !size.isAccessibilitySize { Spacer() }
                Text("\(job.reviewed) / \(job.assets.count)").font(.subheadline.weight(.semibold))
                    .monospacedDigit().foregroundStyle(Color.curator)
            }
            if job.running {
                if !pending {
                    ReviewProgress(review: review, job: job, active: app.busy && !review.withdrawalPending)
                }
                if job.reviewed == job.assets.count { ProgressView("Reassessing unlocked items") }
                else { ProgressView(value: Double(job.reviewed), total: Double(job.assets.count)) }
                if let request = job.requests.first {
                    Text("\(job.requests.count) pending · \(request.label)").font(.footnote)
                }
            } else {
                DisclosureGroup(isExpanded: $verification) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Analysis time · \(job.usage.elapsedMs) ms")
                        Text("\(job.picks.count) kept · \(job.decisions.count - job.picks.count) alternatives · \(job.gaps.count) pending")
                        Text("\(job.bytes) bytes · \(job.originals) originals")
                    }.font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                } label: {
                    let videos = job.decisions.filter { review.catalog[$0.id]?.asset.kind == .video }.count
                    let others = job.decisions.count - job.picks.count
                    let alternatives = others == 1 ? "1 alternative" : "\(others) alternatives"
                    Text(Endpoint.internalBuild ? "\(job.picks.count) picked · \(alternatives)" :
                         "\(job.reviewed - videos) photos · \(videos) videos · \(Set(job.decisions.map(\.event)).count) events")
                        .font(.subheadline.weight(.medium)).foregroundStyle(Color.curator)
                }.frame(minHeight: 44).accessibilityIdentifier("verification")
            }
            Text(job.message).font(.footnote).foregroundStyle(Color.curatorSupportingText)
            if job.mode == .live && !review.canCorrect && job.running {
                Text("Expected for new turns · GPT-6 Luna Medium").font(.caption).foregroundStyle(Color.curatorSupportingText)
            }
            if review.canCorrect && !job.newWorkAllowed && !job.decisions.isEmpty {
                Text("You can still lock or replace reviewed choices.").font(.subheadline)
            } else if (job.status == .failed || job.status == .cancelled) && !job.resumeAllowed && !job.retryAllowed {
                Text("No review attempts remain.").font(.subheadline)
            }
            if let pick = job.picks.first(where: \.locked), let item = review.catalog[pick.id] {
                Label("Locked · \(item.asset.time) · \(pick.id)", systemImage: "lock.fill")
                    .font(.subheadline).foregroundStyle(Color.curator)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Locked pick \(pick.id) at \(item.asset.time)")
                    .accessibilityIdentifier("manualPick")
            }
        }.deskPanel()
    }

    private func finishButton(_ job: Job) -> some View {
        Button("Finish with verified picks", systemImage: "checkmark.circle") {
            finishRevision = job.revision
        }.disabled(app.busy).frame(minHeight: 44).accessibilityIdentifier("finishReview")
        .confirmationDialog("Keep the reviewed items and leave the rest unreviewed?", isPresented: Binding(
            get: { finishRevision != nil }, set: { if !$0 { finishRevision = nil } }
        ), titleVisibility: .visible, presenting: finishRevision) { revision in
            Button("Finish with gaps") { app.act(Action(action: "finish", revision: revision)) }
                .accessibilityIdentifier("confirmFinish")
        } message: { _ in
            Text("You can edit and export the verified choices. You won’t be able to resume this batch.")
        }
    }

    @ViewBuilder private func controls(_ job: Job) -> some View {
        if review.withdrawalPending {
            VStack(alignment: .leading, spacing: 8) {
                Label("Audio opt-out pending", systemImage: "speaker.slash").font(.headline)
                Text("Transfers are paused until the server confirms that audio is off.")
                    .font(.subheadline)
                Primary("Turn off audio on server", "speaker.slash", "withdrawAudio") {
                    app.act(Action(action: "audio", enabled: false))
                }.disabled(app.busy)
            }
        } else if job.running && app.busy {
            Primary("Pause transfer", "pause", "pauseReview") { app.pause() }
        } else if !review.pendingDetails.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("The reviewer requested a closer look.").font(.headline)
                ForEach(review.pendingDetails) { request in
                    if let item = review.catalog[request.asset] {
                        HStack {
                            Thumbnail(item: item, edge: 180, fit: true)
                                .frame(width: 74).clipShape(RoundedRectangle(cornerRadius: 6))
                            Text("\(item.id) · \(request.label)").font(.caption)
                        }
                    }
                }
                Text(job.mode == .live
                     ? "Up to 512 KiB each to your paired server and OpenAI. No originals. Another review may cost more."
                     : "Up to 512 KiB each to your Mac for offline replay. No originals.")
                    .font(.footnote).foregroundStyle(Color.curatorSupportingText)
                Primary("Send requested details", "magnifyingglass", "approveDetails") { app.sendDetails() }
                DestructiveAction("Decline and stop") { app.act(Action(action: "cancel")) }
                    .frame(minHeight: 44).accessibilityIdentifier("declineDetails")
            }.deskPanel()
        } else if review.canContinue {
            if review.inFlight != nil {
                Text("One upload is unconfirmed. Continue checks the server before resending. If the item changed, cancel the review.")
                    .font(.subheadline)
            }
            Primary("Continue", "play", "resumeReview") { app.refresh(continueWork: true) }
        } else if review.canResume {
            Primary("Resume review", "play", "resumeCancelled") { app.act(Action(action: "resume")) }
                .disabled(app.busy)
        }
        if review.permits(Action(action: "finish")) {
            finishButton(job)
        }
        let canCancel = review.permits(Action(action: "cancel")) && review.pendingDetails.isEmpty
        if review.canRetry || canCancel {
            HStack {
                if review.canRetry {
                    Button("Retry review") { retryRevision = job.revision }.disabled(app.busy)
                }
                Spacer()
                if canCancel {
                    DestructiveAction("Cancel review") { cancelling = true }
                        .accessibilityIdentifier("cancelReview")
                }
            }
            .frame(minHeight: 44)
        }
    }

    @ViewBuilder private func audit(_ job: Job) -> some View {
        Label(review.approvedAudio ? "Sound enabled" : "Sound off",
              systemImage: review.approvedAudio ? "speaker.wave.2" : "speaker.slash").font(.headline)
        Text("Playback uses local sound. No transcript is created.")
            .font(.subheadline).foregroundStyle(Color.curatorSupportingText)
        Text("Transfer & cost").font(.headline)
        if let endpoint = app.connection?.endpoint, !review.catalog.isFixture { Destination(endpoint: endpoint) }
        if job.mode == .live { Text(job.auditProvider).font(.subheadline) }
        Text("\(job.bytes) bytes received · \(job.originals) originals · \(job.audioBytes) audio bytes")
            .font(.subheadline)
        Text("\(job.usage.input) input and \(job.usage.output) output tokens · \(job.usage.elapsedMs) ms")
            .font(.subheadline).monospacedDigit()
        Text("Estimated cost · \(job.usage.usd.formatted(.currency(code: "USD").precision(.fractionLength(2...6))))")
        if app.connection?.endpoint.hosted == true {
            Text("InnoSage covers this estimate.").font(.footnote)
        }
        if !Endpoint.internalBuild {
            AudioPermission(mode: job.mode, allowed: Binding(get: { review.approvedAudio }, set: { enabled in
                if enabled { enabling = true } else { app.act(Action(action: "audio", enabled: false)) }
            }), identifier: "audioConsent", recipient: app.connection?.endpoint.destination ?? "your server")
            .disabled(review.withdrawalPending || (!review.approvedAudio && (app.busy || job.status == .reviewing)))
            Text(review.withdrawalPending ? "Waiting for the server to confirm audio is off." :
                    "Turning audio off stops new requests. It can’t recall previously processed sound.")
                .font(.footnote).foregroundStyle(Color.curatorSupportingText)
        }
        DisclosureGroup("Evidence sent · \(review.receipts.count)", isExpanded: $expanded) {
            ForEach(review.receipts.values.sorted(by: { $0.request.asset < $1.request.asset }),
                    id: \.request.id) { receipt in
                Text("\(receipt.request.asset) · \(receipt.request.label) · \(receipt.bytes) bytes")
                    .frame(maxWidth: .infinity, alignment: .leading).font(.footnote).padding(.vertical, 4)
            }
        }
    }
}

extension Request {
    var label: String {
        var text = kind.rawValue.capitalized
        if endMs > 0 { text += " · \(startMs)–\(endMs) ms" }
        if !timesMs.isEmpty { text += " · " + timesMs.map(String.init).joined(separator: ", ") + " ms" }
        if let crop { text += " · Crop " + crop.map { $0.formatted() }.joined(separator: ", ") }
        return text
    }
}

struct DetailScreen: View {
    @Environment(Curator.self) private var app
    let review: Review
    let id: String
    @State private var replacement: Decision?
    @Environment(\.dynamicTypeSize) private var size
    var body: some View {
        if let job = review.job, let pick = job.decisions.first(where: { $0.id == id }),
           let item = review.catalog[id] {
            let alternatives = job.decisions.filter {
                !$0.pick && !$0.locked && (review.catalog[$0.id]?.asset.kind == .video) == (item.asset.kind == .video)
            }.sorted { ($0.scene == pick.scene ? 0 : 1, $0.id) < ($1.scene == pick.scene ? 0 : 1, $1.id) }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    Text(pick.scene).font(.title2.bold())
                    if let peer = alternatives.first, let other = review.catalog[peer.id], pick.pick && !pick.locked {
                        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout()) :
                            AnyLayout(HStackLayout(alignment: .top, spacing: 10))
                        layout {
                            comparison(item, pick, selected: true)
                            comparison(other, peer, selected: false)
                        }
                        if review.canCorrect {
                            Primary("Replace with \(other.id)", "arrow.left.arrow.right", "replaceFirst") {
                                replacement = peer
                            }.disabled(app.busy)
                        }
                    } else {
                        Thumbnail(item: item, edge: 1280, fit: true)
                        Text(pick.reason)
                        if item.asset.kind != .photo { Play(item: item, pick: pick, key: "playDetail") }
                    }
                    if review.canCorrect {
                        Button(pick.locked ? "Unlock choice" : Endpoint.internalBuild && pick.pick ? "Keep this pick" : "Lock choice",
                               systemImage: pick.locked ? "lock.open" : "lock") {
                            app.act(Action(action: pick.locked ? "unlock" : "lock", asset: pick.id))
                        }.disabled(app.busy).frame(minHeight: 44).accessibilityIdentifier("lockChoice")
                        if !pick.locked {
                            let command = Action(action: pick.pick ? "exclude" : "keep",
                                                 asset: pick.id, revision: job.revision)
                            if review.permits(command) {
                                Button(pick.pick ? "Move to alternatives & lock" : "Keep & lock",
                                       systemImage: pick.pick ? "minus.circle" : "checkmark.circle") {
                                    app.act(command)
                                }.disabled(app.busy).frame(minHeight: 44).accessibilityIdentifier("changeChoice")
                            } else if !pick.pick {
                                Text("All nine photo slots are in use. Open a pick to replace it.")
                                    .font(.footnote).foregroundStyle(Color.curatorSupportingText)
                            }
                        }
                    }
                    Text("Evidence reviewed").font(.headline)
                    ForEach(pick.evidence, id: \.self) { key in
                        if let receipt = review.receipts[key] {
                            Text("\(receipt.request.label) · \(receipt.bytes) bytes").font(.footnote)
                        }
                    }
                    if item.asset.kind != .photo && !pick.evidence.contains(where: {
                        review.receipts[$0]?.request.kind == .audio
                    }) { Text("No sound reviewed.").font(.footnote) }
                    if !pick.quality.isEmpty { Text(pick.quality.joined(separator: ", ").capitalized) }
                    if pick.pick && !pick.locked && alternatives.count > 1 {
                        Text("More alternatives").font(.title3.bold())
                        ForEach(alternatives.dropFirst()) { peer in
                            if let other = review.catalog[peer.id] {
                                comparison(other, peer, selected: false)
                                if review.canCorrect {
                                    Button("Replace with \(other.id)") { replacement = peer }
                                        .frame(minHeight: 44).disabled(app.busy)
                                }
                            }
                        }
                    }
                }.padding()
            }
            .navigationTitle(pick.event)
            .navigationBarTitleDisplayMode(.inline)
            .confirmationDialog("Replace this pick and lock both choices?", isPresented: Binding(
                get: { replacement != nil }, set: { if !$0 { replacement = nil } }
            ), titleVisibility: .visible, presenting: replacement) { peer in
                Button("Replace pick") {
                    app.act(.replace(pick.id, peer.id))
                    app.path.removeLast()
                }.accessibilityIdentifier("confirmReplacement")
            }
        }
    }

    private func comparison(_ item: LocalItem, _ pick: Decision, selected: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Thumbnail(item: item, edge: 960, fit: true).clipShape(RoundedRectangle(cornerRadius: 12))
            Text((selected ? "Pick · " : "Alternative · ") + item.id).font(.headline)
            Text(pick.reason).font(.subheadline)
            if item.asset.kind != .photo { Play(item: item, pick: pick, key: "playDetail") }
        }
    }
}
