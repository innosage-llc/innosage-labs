import SwiftUI
#if DEBUG && targetEnvironment(simulator)
import CryptoKit
#endif

struct Delivery: View {
    @Environment(Curator.self) private var app
    @State private var share = false
    @State private var favorite = false

    private func selected(_ item: LocalItem) -> some View {
        Label("\(item.asset.kind.label) · \(item.asset.time) · \(item.id)", systemImage: item.asset.kind.icon)
            .font(.subheadline)
    }

    var body: some View {
        if let review = app.selected, review.job != nil {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("\(app.exportPicks.count) selected").font(.title2.bold())
                    let items = app.exportPicks.compactMap { review.catalog[$0.asset] }
                    if items.count == 1, let item = items.first {
                        selected(item)
                    } else if items.count > 1 {
                        DisclosureGroup("Review selected items") {
                            ForEach(items) { item in selected(item) }
                        }.accessibilityIdentifier("selectedItems")
                    }
                    if items.contains(where: { $0.asset.kind == .video }) {
                        Text("Video picks use the highlighted range.").foregroundStyle(Color.curatorSupportingText)
                    }
                    if items.contains(where: { $0.asset.kind == .live }) {
                        Text("Live Photos include the still and its paired movie. Some destinations show them separately.")
                            .foregroundStyle(Color.curatorSupportingText)
                    }
                    if !app.exportPicks.isEmpty {
                        Primary("Share local media", "square.and.arrow.up", "sharePicks") { share = true }
                        if !review.catalog.isFixture {
                            Button("Mark favorites in Photos", systemImage: "heart") { favorite = true }
                                .frame(minHeight: 44)
                        }
                    }
                    Button("Export decisions only", systemImage: "doc.text") { app.shareReport() }
                        .frame(minHeight: 44).accessibilityIdentifier("exportDecisions")
                    Text("The full review report contains all decisions, text, times and evidence references. It includes no media.")
                        .font(.footnote).foregroundStyle(Color.curatorSupportingText)
                }.padding()
            }
            .navigationTitle("Save or share")
            .confirmationDialog("Share these copies? Local files may include location, metadata and sound, even if audio review was off.",
                                isPresented: $share, titleVisibility: .visible) {
                Button("Prepare copies") { app.deliver(favorite: false) }.accessibilityIdentifier("confirmShare")
            }
            .confirmationDialog("Mark \(app.exportPicks.count) original items as favorites in Photos? This can sync to other devices.",
                                isPresented: $favorite, titleVisibility: .visible) {
                Button("Mark favorites") { app.deliver(favorite: true) }
            }
        }
    }
}

struct ActivityView: UIViewControllerRepresentable {
    let files: SharedFiles
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: files.urls, applicationActivities: nil)
        #if DEBUG && targetEnvironment(simulator)
        if Fixture.active && Fixture.hosted {
            // Record only the generated simulator items actually passed to UIKit.
            let items = files.urls.map { url in
                let data = try? Data(contentsOf: url)
                return ["file": url.lastPathComponent,
                        "sha256": data.map { SHA256.hash(data: $0).map { String(format: "%02x", $0) }.joined() } ?? ""]
            }
            try? JSONEncoder().encode(items).write(to: Fixture.root.appending(path: "hosted-share.json"), options: .atomic)
        }
        #endif
        controller.view.accessibilityIdentifier = "nativeShare"
        controller.completionWithItemsHandler = { _, _, _, _ in files.remove() }
        return controller
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct Instruction: View {
    @Environment(Curator.self) private var app
    @State private var instruction = ""
    @State private var comparison = Set<String>()
    @State private var comparisonSeeded = false
    private var text: String { instruction.trimmingCharacters(in: .whitespacesAndNewlines) }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Give feedback").font(.title2.bold())
                TextField("Favor quieter moments", text: $instruction, axis: .vertical)
                    .textFieldStyle(.roundedBorder).lineLimit(3...6).accessibilityIdentifier("instructions")
                Text(app.selected?.job?.mode == .live ?
                     "Reassess can use previews alone. Use Compare fine detail below for focus or texture. New evidence and feedback go to your server and OpenAI. Charges may apply." :
                     "Try “Favor quiet moments” in the scripted replay. Your locked choices stay in place.")
                    .foregroundStyle(Color.curatorSupportingText)
                Text("\(text.unicodeScalars.count) of 500").font(.caption)
                Primary("Reassess unlocked items", "arrow.triangle.2.circlepath", "submitInstructions") {
                    app.sheet = nil
                    app.act(Action(action: "reassess", instruction: text))
                }.disabled(text.isEmpty || text.unicodeScalars.count > 500)
                Divider()
                if let review = app.selected, let job = review.job, job.mode == .live {
                    let eligible = job.decisions.filter { decision in
                        !decision.locked && review.catalog[decision.id]?.asset.kind == .photo
                    }
                    if eligible.count >= 2 {
                        VStack(alignment: .leading, spacing: 12) {
                            Text("Compare fine detail").font(.headline)
                            Text("Choose 2 to 8 unlocked photos when fine focus or texture matters. Send previews first, then approve any requested details. A comparison with insufficient evidence keeps your earlier choices.")
                                .font(.footnote).foregroundStyle(Color.curatorSupportingText)
                            LazyVStack {
                                ForEach(eligible) { decision in
                                    if let item = review.catalog[decision.id] {
                                        Button {
                                            if comparison.contains(decision.id) { comparison.remove(decision.id) }
                                            else if comparison.count < 8 { comparison.insert(decision.id) }
                                        } label: {
                                            HStack(spacing: 12) {
                                                Thumbnail(item: item, edge: 160)
                                                    .frame(width: 64, height: 64).clipShape(RoundedRectangle(cornerRadius: 8))
                                                VStack(alignment: .leading) {
                                                    Text(decision.scene).lineLimit(1)
                                                    Text(decision.id).font(.caption.monospaced()).foregroundStyle(Color.curatorSupportingText)
                                                }
                                                Spacer()
                                                Image(systemName: comparison.contains(decision.id) ? "checkmark.circle.fill" : "circle")
                                            }
                                        .contentShape(Rectangle())
                                        }.buttonStyle(.plain)
                                        .accessibilityValue(comparison.contains(decision.id) ? "Selected" : "Available")
                                        .accessibilityIdentifier("compareAsset-\(decision.id)")
                                    }
                                }
                            }
                            Text("\(comparison.count) of 8 selected").font(.caption)
                            let room = review.hasRoomForWinner(in: comparison)
                            if !room {
                                Text("Nine photos are already kept. Include a current pick or move one to alternatives first.")
                                    .font(.footnote)
                            }
                            Primary("Compare selected photos", "viewfinder", "comparePhotos") {
                                app.sheet = nil
                                app.act(Action(action: "compare", instruction: text,
                                               revision: job.revision, assets: eligible.map(\.id).filter(comparison.contains)))
                            }.disabled(!room || text.isEmpty || comparison.count < 2 || text.unicodeScalars.count > 500)
                        }
                        .onAppear {
                            guard !comparisonSeeded else { return }
                            comparisonSeeded = true
                            if eligible.count == 2 { comparison = Set(eligible.map(\.id)) }
                        }
                    }
                }
            }.padding()
        }.navigationTitle("Reassess unlocked items")
    }
}
