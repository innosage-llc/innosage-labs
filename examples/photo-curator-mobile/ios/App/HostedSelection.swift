import Photos
import SwiftUI

/// The access check never owns the photo grid or its local selection.
struct HostedSelection: View {
    @Environment(Curator.self) private var app
    @Binding var choosing: Bool
    @State private var photos: PHFetchResult<PHAsset>?
    @State private var selected = [String]()
    @State private var page = 0
    private let pageSize = 12

    private func reload() {
        guard app.sceneActive, !choosing else { return }
        guard [.limited, .full].contains(app.access) else {
            photos = nil
            return
        }
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.includeAllBurstAssets = true
        photos = PHAsset.fetchAssets(with: .image, options: options)
        if page * pageSize >= photos?.count ?? 0 { page = 0 }
    }

    private func item(_ asset: PHAsset, index: Int) -> LocalItem {
        // Stills only, including the still component of Live Photos.
        let parts = Calendar.current.dateComponents([.hour, .minute], from: asset.creationDate ?? .distantPast)
        let minute = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
        return LocalItem(asset: Asset(id: String(format: "a%03d", index + 1), kind: .photo,
                                      durationMs: 0, day: 0, minute: minute, available: true),
                         localIdentifier: asset.localIdentifier)
    }

    private func analyze() {
        // Resolve by stable local ID, never by a possibly changed grid position.
        let assets = PHAsset.fetchAssets(withLocalIdentifiers: selected, options: nil)
        let byID = Dictionary(uniqueKeysWithValues: (0..<assets.count).map { index in
            let asset = assets.object(at: index)
            return (asset.localIdentifier, asset)
        })
        var items = [LocalItem]()
        for id in selected {
            guard let asset = byID[id],
                  asset.mediaType == .image else {
                app.notice = "A selected photo is unavailable. Check Photos access or clear the selection."
                return
            }
            items.append(item(asset, index: items.count))
        }
        app.start(audio: false, allowAI: true, selection: Catalog(items: items, title: items.count == 1 ? "1 photo" : "\(items.count) photos"))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if Fixture.hosted {
                Label("Local simulation · Generated photos", systemImage: "testtube.2")
                    .font(.headline)
            }
            if app.deviceUnsupported, let issue = app.verificationIssue {
                Text(issue).accessibilityIdentifier("unsupportedDevice")
            }
            switch app.access {
            case .ask:
                Text("Choose the photos you’d like to compare. They stay here until you tap Analyze.")
                Primary("Choose photos", "photo.on.rectangle", "choosePhotos") {
                    Task { await app.requestPhotos() }
                }
            case .blocked:
                Text("Allow access to your selected photos in Settings.")
                SettingsLink()
            case .limited, .full:
                if app.access == .limited {
                    Button("Manage allowed photos") { choosing = true }.frame(minHeight: 44)
                }
                if let photos, photos.count > 0 {
                    grid(photos)
                } else {
                    Text("No photos here yet. Add photos in Photos and return here.")
                }
            }
            if app.busy && app.active == nil {
                ProgressView("Checking access…").accessibilityIdentifier("checkingAccess")
            } else if !app.deviceUnsupported && (app.connection == nil || app.serviceBlocked || app.blockedByBalance) {
                Text(app.verificationIssue ?? "Analysis is paused. Your choices stay on this iPhone. Try again later.")
                    .foregroundStyle(Color.curatorSupportingText)
                Button("Check again") { app.verifyInstallation() }
                    .frame(minHeight: 44).accessibilityIdentifier("retryAccess")
            }
            if !selected.isEmpty {
                let count = selected.count == 1 ? "1 photo" : "\(selected.count) photos"
                Text("Analyze sends small previews and capture times for \(count) to InnoSage and OpenAI. InnoSage pays. Originals, filenames, locations and audio stay here.")
                    .accessibilityIdentifier("reviewConsent")
                Text("Faces and text may be visible. Temporary previews expire on the service within 30 minutes. OpenAI may retain content for up to 30 days.")
                    .font(.footnote).foregroundStyle(Color.curatorSupportingText)
            }
            Primary("Analyze", "sparkle.magnifyingglass", "analyze") { analyze() }
                .disabled(selected.isEmpty || app.busy || app.connection == nil || app.serviceBlocked || app.blockedByBalance ||
                          ![.limited, .full].contains(app.access))
        }
        .onAppear(perform: reload)
        .onChange(of: app.access) { reload() }
        .onChange(of: choosing) { reload() }
        .onChange(of: app.sceneActive) { reload() }
        .onChange(of: app.connection?.scope) { prior, next in
            if prior != nil && next == nil { selected.removeAll() }
        }
    }

    private func identifier(_ asset: PHAsset, index: Int) -> String {
        #if DEBUG && targetEnvironment(simulator)
        if Fixture.hosted, let name = PHAssetResource.assetResources(for: asset).first?.originalFilename,
           ["Curator-A.jpg", "Curator-B.jpg"].contains(name) {
            return "choose-" + name
        }
        #endif
        return "choose-\(index)"
    }

    @ViewBuilder private func grid(_ photos: PHFetchResult<PHAsset>) -> some View {
        let first = page * pageSize
        let end = min(first + pageSize, photos.count)
        HStack {
            Text("\(selected.count) selected").font(.headline).accessibilityIdentifier("selectionCount")
            Spacer()
            if !selected.isEmpty {
                Button("Clear") { selected.removeAll() }.frame(minHeight: 44)
            }
        }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 90), spacing: 5)], spacing: 5) {
            ForEach(first..<end, id: \.self) { index in
                let asset = photos.object(at: index)
                let id = asset.localIdentifier
                let chosen = selected.contains(id)
                Button {
                    if chosen { selected.removeAll { $0 == id } }
                    else if selected.count < 128 { selected.append(id) }
                    else { app.notice = "Choose up to 128 photos at a time." }
                } label: {
                    Thumbnail(item: item(asset, index: index), edge: 240)
                        .id(id)
                        .overlay(alignment: .bottomTrailing) {
                            Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                                .font(.title2).foregroundStyle(.white, Color.curator)
                                .background(.black.opacity(0.5), in: Circle()).padding(6)
                        }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Photo \(index + 1)")
                .accessibilityAddTraits(chosen ? .isSelected : [])
                .accessibilityIdentifier(identifier(asset, index: index))
            }
        }
        if photos.count > pageSize {
            HStack {
                Button("Newer") { page -= 1 }.disabled(page == 0)
                Spacer()
                Text("\(first + 1)–\(end) of \(photos.count)").font(.subheadline)
                Spacer()
                Button("Older") { page += 1 }.disabled(end == photos.count)
            }.frame(minHeight: 44)
        }
    }
}
