import SwiftUI

struct Delivery: View {
    @Environment(Curator.self) private var app
    @State private var share = false
    @State private var favorite = false

    var body: some View {
        if let review = app.selected, review.job != nil {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("\(app.exportPicks.count) selected").font(.title2.bold())
                    ForEach(app.exportPicks) { pick in
                        if let item = review.catalog[pick.asset] {
                            Label("\(item.asset.kind.label) · \(item.asset.time) · \(item.id)", systemImage: item.asset.kind.icon)
                                .font(.subheadline)
                        }
                    }
                    Text("Video picks use the highlighted range. Live Photos include the still and its paired movie. Some destinations show them separately.")
                        .foregroundStyle(.secondary)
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
                        .font(.footnote).foregroundStyle(.secondary)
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
                    .foregroundStyle(.secondary)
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
                                .font(.footnote).foregroundStyle(.secondary)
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
                                                    Text(decision.id).font(.caption.monospaced()).foregroundStyle(.secondary)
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
