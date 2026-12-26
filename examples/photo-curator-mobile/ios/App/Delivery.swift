import SwiftUI

struct Delivery: View {
    @Environment(Curator.self) private var app
    @State private var share = false
    @State private var favorite = false

    var body: some View {
        if let review = app.selected, let job = review.job {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("\(job.picks.count) selected").font(.title2.bold())
                    Text("Video picks use the highlighted range. Live Photos include the still and its paired movie. Some destinations show them separately.")
                        .foregroundStyle(.secondary)
                    if !job.picks.isEmpty {
                        Primary("Share local media", "square.and.arrow.up", "sharePicks") { share = true }
                        if !review.catalog.isFixture {
                            Button("Mark favorites in Photos", systemImage: "heart") { favorite = true }
                                .frame(minHeight: 44)
                        }
                    }
                    Button("Export decisions only", systemImage: "doc.text") { app.shareReport() }
                        .frame(minHeight: 44).accessibilityIdentifier("exportDecisions")
                    Text("The decision report contains review text, times and evidence references. It includes no media.")
                        .font(.footnote).foregroundStyle(.secondary)
                }.padding()
            }
            .navigationTitle("Save or share")
            .confirmationDialog("Share these copies? Local files may include location, metadata and sound, even if audio review was off.",
                                isPresented: $share, titleVisibility: .visible) {
                Button("Prepare copies") { app.deliver(favorite: false) }.accessibilityIdentifier("confirmShare")
            }
            .confirmationDialog("Mark \(job.picks.count) original items as favorites in Photos? This can sync to other devices.",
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
    private var text: String { instruction.trimmingCharacters(in: .whitespacesAndNewlines) }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("What should change?").font(.title2.bold())
                TextField("Favor quieter moments", text: $instruction, axis: .vertical)
                    .textFieldStyle(.roundedBorder).lineLimit(3...6).accessibilityIdentifier("instructions")
                Text("Locked choices stay in place. Instructions and fresh evidence go to the same server and reviewer. A live reassessment may cost more.")
                    .foregroundStyle(.secondary)
                Text("\(text.unicodeScalars.count) of 500").font(.caption)
                Primary("Reassess unlocked items", "arrow.triangle.2.circlepath", "submitInstructions") {
                    app.sheet = nil
                    app.act(Action(action: "reassess", instruction: text))
                }.disabled(text.isEmpty || text.unicodeScalars.count > 500)
            }.padding()
        }.navigationTitle("Reassess")
    }
}
