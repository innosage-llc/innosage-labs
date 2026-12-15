import SwiftUI

private struct Note: Hashable, Identifiable {
    let title: String
    let body: String

    var id: String { title }
}

#if STUDIO_REFRESH
private let emptyTitle = "No field notes yet"
private let firstNote = Note(title: "Harbor walk", body: "Meet at the north pier at 8:30.")
#else
private let emptyTitle = "No field notes"
private let firstNote = Note(title: "Harbor walk", body: "Meet at the north pier at 8:00.")
#endif

private let notes = [
    firstNote,
    Note(title: "Trail survey", body: "Bring the map and check the east trail marker.")
]

@main
struct CaptureFixture: App {
    var body: some Scene {
        WindowGroup {
            NotesView(state: UserDefaults.standard.string(forKey: "studioState") ?? "empty")
        }
    }
}

private struct NotesView: View {
    let entries: [Note]
    @State private var path: [Note]

    init(state: String) {
        entries = state == "empty" ? [] : notes
        _path = State(initialValue: state == "detail" ? [firstNote] : [])
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if entries.isEmpty {
                    ContentUnavailableView(
                        emptyTitle,
                        systemImage: "note.text",
                        description: Text("Notes you save in the field will appear here.")
                    )
                } else {
                    List(entries) { entry in
                        NavigationLink(value: entry) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(entry.title).font(.headline)
                                Text(entry.body)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
            }
            .navigationTitle("Field Notes")
            .navigationDestination(for: Note.self) { entry in
                VStack(alignment: .leading, spacing: 12) {
                    Text(entry.body).font(.body)
                    Spacer()
                }
                .padding()
                .frame(maxWidth: .infinity, alignment: .leading)
                .navigationTitle(entry.title)
            }
        }
    }
}
