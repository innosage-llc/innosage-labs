import SwiftUI

private extension Array where Element: Hashable {
    var ordered: [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}

extension View {
    func deskPanel() -> some View {
        self.padding(12)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.curator.opacity(0.14)))
    }
}

struct Workbench: View {
    @Environment(Curator.self) private var app
    @Environment(\.dynamicTypeSize) private var size
    let review: Review
    let job: Job
    @Binding var library: Bool
    @Binding var selection: Set<String>
    @State private var lens = Lens.events
    @State private var filter = Filter.all
    @State private var status = Status.all
    @State private var event: String?
    @State private var scene: String?
    @State private var searching = false
    @State private var query = ""

    private enum Lens: String, CaseIterable { case events = "Events", similar = "Similar", time = "Time" }
    private enum Filter: String, CaseIterable { case all = "All", photos = "Photos", videos = "Videos" }
    private enum Status: String, CaseIterable {
        case all = "All decisions", keep = "Keep", other = "Alternatives", locked = "Locked"
    }
    private var candidates: [Decision] { library ? job.picks : job.decisions }
    private var matches: [Decision] {
        candidates.filter { d in
            guard let item = review.catalog[d.id] else { return false }
            let moving = item.asset.kind == .video
            guard filter == .all || (filter == .videos) == moving else { return false }
            guard !searching || query.isEmpty || [d.event, d.scene, d.id, d.reason, item.asset.time]
                .contains(where: { $0.localizedCaseInsensitiveContains(query) }) else { return false }
            return library || status == .all || status == .locked && d.locked ||
                status == .keep && d.pick || status == .other && !d.pick
        }
    }
    private var events: [String] { matches.map(\.event).ordered }
    private var pairs: [[Decision]] { review.similarGroups(matching: matches) }

    var body: some View {
        Group {
            if Endpoint.internalBuild && !library {
                shortlist
            } else {
                browser
            }
        }
        .onChange(of: job.picks.map(\.id)) { _, names in
            selection.formIntersection(names)
        }
    }

    @ViewBuilder private var shortlist: some View {
        if !job.picks.isEmpty {
            Text(Fixture.hosted ? "Simulated picks" : "Your shortlist").font(.title2.bold())
                .accessibilityIdentifier("shortlist")
            if job.decisions.count > job.picks.count {
                Text("Tap a pick to compare it with the alternatives.").font(.subheadline)
            }
            photos(job.picks)
        }
        let others = job.decisions.filter { !$0.pick }
        if !others.isEmpty {
            Text("Alternatives").font(.title3.bold())
            photos(others)
        }
    }

    private var browser: some View {
        Group {
            if library {
                Text("Curated library").font(.title2.bold())
            } else if let event {
                Button("All events", systemImage: "chevron.left") { self.event = nil; scene = nil }
                    .frame(minHeight: 44).accessibilityIdentifier("allEvents")
                Text(event).font(.title2.bold())
            } else {
                Picker("Browse", selection: $lens) {
                    ForEach(Lens.allCases, id: \.self) { view in Text(view.rawValue).tag(view) }
                }.pickerStyle(.segmented).accessibilityIdentifier("lenses")
            }
            tools
            if matches.isEmpty || (!library && lens == .similar && pairs.isEmpty) {
                Text("No matches. Try another filter or browse by time.").foregroundStyle(Color.curatorSupportingText)
            } else if library {
                ForEach(events, id: \.self) { label in
                    let group = matches.filter { $0.event == label }
                    VStack(alignment: .leading, spacing: 8) {
                        selectionHeader(label, group)
                        photos(group)
                    }.deskPanel()
                }
            } else if let event {
                eventDesk(event)
            } else if lens == .events {
                ForEach(events, id: \.self) { label in
                    card(label, group: matches.filter { $0.event == label })
                }
            } else if lens == .similar {
                ForEach(pairs, id: \.first?.id) { group in
                    if let first = group.first {
                        section("\(first.scene) · \(group.count) shown", group)
                    }
                }
            } else {
                ForEach(matches, id: \.id) { d in section(d.scene, [d]) }
            }
        }
        .onChange(of: library) { _, _ in
            event = nil; scene = nil; filter = .all; lens = .events; status = .all
            searching = false; query = ""
        }
        .onChange(of: lens) { _, _ in filter = .all; status = .all }
        .onChange(of: filter) { _, _ in scene = nil }
        .onChange(of: status) { _, _ in scene = nil }
        .onChange(of: query) { _, _ in scene = nil }
        .onChange(of: job.decisions) { _, current in
            if let event, !current.contains(where: { $0.event == event }) { self.event = nil }
            scene = nil
        }
    }

    private var tools: some View {
        VStack(spacing: 6) {
            let source = candidates.filter { event == nil || $0.event == event }
            let videos = source.filter { review.catalog[$0.id]?.asset.kind == .video }.count
            Picker("Media", selection: $filter) {
                Text("All \(source.count)").tag(Filter.all)
                Text("Photos \(source.count - videos)").tag(Filter.photos)
                Text("Videos \(videos)").tag(Filter.videos)
            }.pickerStyle(.segmented).accessibilityIdentifier("mediaType")
            HStack {
                if !library {
                    Menu {
                        Picker("Decisions", selection: $status) {
                            ForEach(Status.allCases, id: \.self) { tag in Text(tag.rawValue).tag(tag) }
                        }
                    } label: {
                        Label(status == .all ? "Keep \(source.filter(\.pick).count) · Alternatives \(source.filter { !$0.pick }.count)" :
                                status.rawValue, systemImage: "line.3.horizontal.decrease.circle")
                            .multilineTextAlignment(.leading)
                    }.accessibilityIdentifier("decisionFilter")
                } else {
                    Text("\(events.count) \(events.count == 1 ? "event" : "events") · \(matches.count) \(matches.count == 1 ? "item" : "items")").foregroundStyle(Color.curatorSupportingText)
                }
                Spacer()
                Button { searching.toggle() } label: {
                    Image(systemName: searching ? "xmark.circle" : "magnifyingglass")
                        .frame(width: 44, height: 44)
                }.accessibilityLabel(searching ? "Close search" : "Search")
            }.font(.subheadline.weight(.medium)).frame(minHeight: 44)
            if searching {
                TextField("Search events, scenes or time", text: $query).textFieldStyle(.roundedBorder)
            }
        }
    }

    private func card(_ label: String, group: [Decision]) -> some View {
        let scenes = group.map(\.scene).ordered
        let cover = group.first(where: \.pick) ?? group.first
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) :
            AnyLayout(HStackLayout(alignment: .center, spacing: 12))
        return VStack(alignment: .leading, spacing: 6) {
            Button { event = label } label: {
                layout {
                    if let cover, let item = review.catalog[cover.id] {
                        Thumbnail(item: item, fit: true)
                            .frame(maxWidth: size.isAccessibilitySize ? .infinity : 132)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text(label).font(.headline)
                        if let first = group.first, let asset = review.catalog[first.id]?.asset {
                            Text("Day \(asset.day + 1) · \(asset.time)").foregroundStyle(Color.curatorSupportingText)
                        }
                        Text("\(group.count) \(group.count == 1 ? "item" : "items") · \(group.filter(\.pick).count) kept")
                            .foregroundStyle(Color.curatorSupportingText)
                        Label("Open event", systemImage: "arrow.right.circle.fill")
                            .foregroundStyle(Color.curator).fontWeight(.semibold)
                    }.font(.subheadline).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("event-\(group.first?.id ?? "")")
            DisclosureGroup(scenes.count == 1 ? "1 scene" : "\(scenes.count) scenes") {
                ForEach(scenes, id: \.self) { title in
                    Button { event = label; scene = title } label: {
                        Text(title).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }.accessibilityIdentifier("scene-\(group.first { $0.scene == title }?.id ?? "")")
                }
            }.frame(minHeight: 44).font(.subheadline.weight(.medium))
        }.deskPanel()
    }

    @ViewBuilder private func eventDesk(_ label: String) -> some View {
        let group = matches.filter { $0.event == label }
        let scenes = group.map(\.scene).ordered
        if !scenes.isEmpty {
            Picker("Scenes", selection: $scene) {
                Text("All scenes").tag(String?.none)
                ForEach(scenes, id: \.self) { Text($0).tag(Optional($0)) }
            }.frame(minHeight: 44).accessibilityIdentifier("scenes")
            ForEach(scenes.filter { scene == nil || $0 == scene }, id: \.self) { title in
                section(title, group.filter { $0.scene == title })
            }
        } else {
            Text("No matches in this event.").foregroundStyle(Color.curatorSupportingText)
        }
    }

    private func selectionHeader(_ label: String, _ group: [Decision]) -> some View {
        let keys = Set(group.map(\.id))
        let selected = keys.isSubset(of: selection)
        return HStack {
            Text(label).font(.headline)
            Spacer()
            Button(selected ? "Deselect all" : "Select all") {
                if selected { selection.subtract(keys) } else { selection.formUnion(keys) }
            }.frame(minHeight: 44).accessibilityIdentifier("select-\(group.first?.id ?? "")")
        }
    }

    private func section(_ title: String, _ group: [Decision]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.headline)
            let stills = group.filter { review.catalog[$0.id]?.asset.kind != .video }
            if !stills.isEmpty { photos(stills) }
            ForEach(group) { pick in
                if let item = review.catalog[pick.id], item.asset.kind == .video {
                    ClipStrip(item: item, pick: pick)
                    decisionState(pick)
                    Text(pick.reason).font(.subheadline)
                    Button("View details", systemImage: "info.circle") { app.path.append(pick.id) }
                        .frame(minHeight: 44).accessibilityIdentifier("detail-\(pick.id)")
                }
            }
        }.deskPanel()
    }

    private func photos(_ group: [Decision]) -> some View {
        let columns = size.isAccessibilitySize || group.count == 1 ? 1 : 2
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(minimum: 0), spacing: 10,
                                                          alignment: .topLeading), count: columns),
                         alignment: .leading, spacing: 15) {
            ForEach(group) { pick in
                if let item = review.catalog[pick.id] {
                    tile(pick, item)
                }
            }
        }
    }

    private func decisionState(_ pick: Decision) -> some View {
        let status = pick.pick ? "Keep" : "Alternative"
        return Text(pick.locked ? "\(status) · Locked" : status)
            .font(.caption.bold()).foregroundStyle(pick.pick ? Color.curator : Color.curatorSupportingText)
            .accessibilityIdentifier("decision-\(pick.id)")
    }

    private func tile(_ pick: Decision, _ item: LocalItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { app.path.append(pick.id) } label: {
                Thumbnail(item: item, fit: true)
                    .overlay(alignment: .topLeading) {
                        Image(systemName: pick.locked ? "lock.fill" : pick.pick ? "checkmark" : "minus")
                            .font(.caption.bold()).foregroundStyle(pick.pick ? Color.curatorLabel : .white).padding(6)
                            .background(pick.pick ? Color.curator : Color.black.opacity(0.6),
                                        in: RoundedRectangle(cornerRadius: 6)).padding(5)
                    }
                    .overlay(alignment: .bottomTrailing) {
                        if item.asset.kind != .photo {
                            Text(item.asset.kind == .video ? pick.range : "LIVE").font(.caption2.bold())
                                .foregroundStyle(.white).padding(4).background(.black.opacity(0.7))
                        }
                    }.clipShape(RoundedRectangle(cornerRadius: 9))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(pick.scene), \(item.asset.time), \(pick.pick ? "kept" : "alternative")")
            .accessibilityIdentifier("detail-\(pick.id)")
            Text("\(pick.id) · \(item.asset.time)").font(.caption.monospacedDigit())
            if library {
                let chosen = selection.contains(pick.id)
                Button(chosen ? "Selected" : "Select", systemImage: chosen ? "checkmark.square.fill" : "square") {
                    if chosen { selection.remove(pick.id) } else { selection.insert(pick.id) }
                }.font(.subheadline).frame(minHeight: 44)
                    .accessibilityIdentifier("toggle-\(pick.id)")
            } else {
                decisionState(pick)
                Text(pick.reason).font(.caption).lineLimit(3).foregroundStyle(Color.curatorSupportingText)
            }
        }
    }
}
