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
                        .font(.caption).foregroundStyle(.secondary)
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
    @State private var event: String?
    @State private var scene: String?
    @State private var picksOnly = true
    @State private var deleting = false
    @State private var cancelling = false
    @State private var retryRevision: Int?
    @State private var finishRevision: Int?
    @State private var enabling = false
    @State private var expanded = false
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if let job = review.job {
                    progress(job)
                    controls(job)
                    if !job.decisions.isEmpty {
                        grid(job)
                        if review.canReassess {
                            Button("Give instructions & reassess", systemImage: "text.bubble") { app.sheet = .reassess }
                                .frame(minHeight: 44).disabled(app.busy).accessibilityIdentifier("reassess")
                        }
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
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                    audit(job)
                } else if app.busy {
                    ProgressView("Connecting to your server…").padding()
                } else {
                    Text("The review was interrupted before the server replied. Check for the existing review first.")
                    Primary("Check & continue", "arrow.clockwise", "retryCreate") {
                        app.refresh(continueWork: true, recreate: true)
                    }
                }
                Button("Refresh from server", systemImage: "arrow.clockwise") { app.refresh() }
                    .disabled(app.busy).frame(minHeight: 44).accessibilityIdentifier("refresh")
                Button("Delete review", role: .destructive) { deleting = true }.frame(minHeight: 44)
                    .accessibilityIdentifier("deleteReview")
            }
            .padding()
        }
        .navigationTitle(review.catalog.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if review.job?.decisions.isEmpty == false {
                Button("Export", systemImage: "square.and.arrow.up") { app.sheet = .output }
                    .disabled(app.busy).accessibilityIdentifier("output")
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
        .confirmationDialog("Share requested audio up to six seconds at a time?", isPresented: $enabling,
                            titleVisibility: .visible) {
            Button("Allow audio") { app.act(Action(action: "audio", enabled: true)) }
        }
    }

    @ViewBuilder private func progress(_ job: Job) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(job.status == .complete ? "Your picks" : job.status == .partial ? "Review with gaps" :
                    job.status == .waiting ? (app.busy && !review.withdrawalPending ? "Sending previews" : "Transfer paused") :
                    job.status.rawValue.capitalized)
                .font(.system(.title, design: .serif).bold())
                .accessibilityIdentifier(job.status.rawValue)
            let clips = job.picks.filter { review.catalog[$0.id]?.asset.kind == .video }.count
            Text("\(job.reviewed) of \(job.assets.count) reviewed · \(job.picks.count - clips) photos · \(clips) videos")
                .font(.subheadline).monospacedDigit()
            if job.running {
                ProgressView(value: Double(job.reviewed), total: Double(job.assets.count))
                if let request = job.requests.first {
                    Text("\(job.requests.count) pending · \(request.label)").font(.footnote)
                }
            }
            Text(job.message).font(.subheadline).foregroundStyle(.secondary)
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
        }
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
        let canCancel = review.permits(Action(action: "cancel"))
        if review.canRetry || canCancel {
            HStack {
                if review.canRetry {
                    Button("Retry review") { retryRevision = job.revision }.disabled(app.busy)
                }
                Spacer()
                if canCancel {
                    Button("Cancel review", role: .destructive) { cancelling = true }
                        .accessibilityIdentifier("cancelReview")
                }
            }
            .frame(minHeight: 44)
        }
    }

    @ViewBuilder private func grid(_ job: Job) -> some View {
        let events = Set(job.decisions.map(\.event)).sorted()
        let matches = job.decisions.filter { event == nil || $0.event == event }
        let scenes = Set(matches.map(\.scene)).sorted()
        let visible = matches.filter { (scene == nil || $0.scene == scene) && (!picksOnly || $0.pick) }
        Picker("Show", selection: $picksOnly) {
            Text("Picks").tag(true)
            Text("All reviewed").tag(false)
        }.pickerStyle(.segmented)
        ViewThatFits(in: .horizontal) {
            HStack { filters(events, scenes) }
            VStack(alignment: .leading) { filters(events, scenes) }
        }
        .onChange(of: event) { _, _ in scene = nil }
        if visible.isEmpty {
            Text("No picks here. Choose All reviewed to browse alternatives.").foregroundStyle(.secondary)
        }
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .topLeading),
                                 count: size.isAccessibilitySize ? 1 : 2), alignment: .leading, spacing: 20) {
            ForEach(visible) { pick in
                if let item = review.catalog[pick.id] {
                    VStack(alignment: .leading, spacing: 5) {
                        Button { app.path.append(pick.id) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Thumbnail(item: item)
                                    .clipShape(RoundedRectangle(cornerRadius: 12))
                                    .overlay(alignment: .bottomLeading) {
                                        HStack(spacing: 4) {
                                            if pick.locked { Image(systemName: "lock.fill") }
                                            Image(systemName: item.asset.kind.icon)
                                            Text(item.asset.time).monospacedDigit()
                                        }
                                        .font(.caption.bold()).foregroundStyle(.white)
                                        .padding(.horizontal, 9).padding(.vertical, 5)
                                        .background(.black.opacity(0.7), in: Capsule()).padding(8)
                                    }
                                Text(pick.scene).font(.headline).multilineTextAlignment(.leading)
                                if !picksOnly { Text(pick.pick ? "Selected" : "Alternative").font(.caption) }
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(pick.scene), \(item.asset.kind.label), \(item.asset.time), \(pick.pick ? "selected" : "alternative")\(pick.locked ? ", locked" : "")")
                        .accessibilityIdentifier(pick.id == visible.first?.id ? "compareFirst" : "detail-\(pick.id)")
                        if item.asset.kind == .video {
                            Play(item: item, pick: pick, key: "playFirst").font(.footnote)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func filters(_ events: [String], _ scenes: [String]) -> some View {
        Picker("Event", selection: $event) {
            Text("All events").tag(String?.none)
            ForEach(events, id: \.self) { Text($0).tag(Optional($0)) }
        }.accessibilityIdentifier("events")
        Spacer()
        Picker("Scene", selection: $scene) {
            Text("All scenes").tag(String?.none)
            ForEach(scenes, id: \.self) { Text($0).tag(Optional($0)) }
        }.accessibilityIdentifier("scenes")
    }

    @ViewBuilder private func audit(_ job: Job) -> some View {
        Divider()
        Text("Transfer & cost").font(.title3.bold())
        if let endpoint = app.connection?.endpoint { Destination(endpoint: endpoint) }
        Text("\(job.bytes) bytes received · \(job.originals) originals · \(job.audioBytes) audio bytes")
            .font(.subheadline)
        Text("\(job.usage.input) input and \(job.usage.output) output tokens · \(job.usage.elapsedMs) ms")
            .font(.subheadline).monospacedDigit()
        Text("Estimated cost · \(job.usage.usd.formatted(.currency(code: "USD").precision(.fractionLength(2...6))))")
        Toggle("Allow requested audio", isOn: Binding(get: { review.approvedAudio }, set: { enabled in
            if enabled { enabling = true } else { app.act(Action(action: "audio", enabled: false)) }
        }))
        .disabled(review.withdrawalPending || (!review.approvedAudio && (app.busy || job.status == .reviewing)))
        .accessibilityIdentifier("audioConsent")
        Text(review.withdrawalPending ? "Waiting for the server to confirm audio is off." :
                "Turning audio off stops new requests. It can’t recall previously processed sound.")
            .font(.footnote).foregroundStyle(.secondary)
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
                        Button(pick.locked ? "Unlock choice" : "Lock choice",
                               systemImage: pick.locked ? "lock.open" : "lock") {
                            app.act(Action(action: pick.locked ? "unlock" : "lock", asset: pick.id))
                        }.disabled(app.busy).frame(minHeight: 44).accessibilityIdentifier("lockChoice")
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
