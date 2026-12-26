import SwiftUI
import AVKit

/// The frames and the player use the local movie, never the server's samples.
struct ClipStrip: View {
    @Environment(Curator.self) private var app
    let item: LocalItem
    let pick: Decision
    @State private var frames: [CGImage] = []
    @State private var playFrom: Int?
    @State private var movie: Movie?
    @State private var player: AVPlayer?
    @State private var error = false

    private var duration: Int { max(1, item.asset.durationMs) }
    private func mark(_ i: Int) -> Int { i * duration / 4 }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 2) {
                ForEach(Array(frames.enumerated()), id: \.offset) { index, frame in
                    Button { playFrom = mark(index) } label: {
                        Color.clear.frame(height: 60)
                            .overlay {
                                Image(decorative: frame, scale: 1).resizable().scaledToFill()
                            }.clipped()
                            .overlay(alignment: .bottomLeading) {
                                Text(stamp(mark(index))).font(.caption2.monospacedDigit())
                                    .foregroundStyle(.white).padding(3).background(.black.opacity(0.65))
                            }
                    }
                    .accessibilityLabel("Play original from \(stamp(mark(index)))")
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .overlay(alignment: .top) {
                if pick.endMs > pick.startMs {
                    GeometryReader { proxy in
                        let unit = proxy.size.width / CGFloat(duration)
                        Rectangle().fill(.yellow)
                            .frame(width: max(3, CGFloat(pick.endMs - pick.startMs) * unit), height: 4)
                            .offset(x: CGFloat(pick.startMs) * unit)
                    }.allowsHitTesting(false)
                }
            }
            Button { playFrom = -1 } label: {
                Label("Play · \(pick.range)", systemImage: "play.fill")
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }.accessibilityIdentifier("play-\(pick.id)")
        }
        .sheet(isPresented: Binding(get: { playFrom != nil }, set: { if !$0 { stopPlayer() } })) {
            NavigationStack {
                Group {
                    if let player {
                        VideoPlayer(player: player).accessibilityIdentifier("player")
                            .onAppear { player.play() }
                    } else if error {
                        ContentUnavailableView("Video unavailable", systemImage: "video.slash")
                    } else { ProgressView() }
                }
                .navigationTitle(playFrom == -1 ? pick.range : "Original")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    Button("Done") { stopPlayer() }.accessibilityIdentifier("closePlayer")
                }
            }
            .task { await preparePlayer() }
        }
        .task(id: app.sceneActive) {
            frames = []
            if app.sceneActive { await loadFrames() } else { stopPlayer() }
        }
        .onDisappear { stopPlayer() }
    }

    private func preparePlayer() async {
        guard let playFrom else { return }
        do {
            let source = try await app.media.movie(item)
            try Task.checkCancellation()
            movie = source
            let track = AVPlayerItem(asset: source.asset)
            if playFrom == -1 && pick.endMs > 0 {
                track.forwardPlaybackEndTime = .ms(pick.endMs)
                track.reversePlaybackEndTime = .ms(pick.startMs)
            }
            let local = AVPlayer(playerItem: track)
            await local.seek(to: .ms(playFrom == -1 ? pick.startMs : playFrom),
                             toleranceBefore: .zero, toleranceAfter: .zero)
            try Task.checkCancellation()
            player = local
        } catch { self.error = true }
    }

    private func stopPlayer() {
        player?.pause()
        player = nil
        movie = nil
        playFrom = nil
        error = false
    }

    private func loadFrames() async {
        do {
            let source = try await app.media.movie(item)
            defer { withExtendedLifetime(source) {} }
            let generator = AVAssetImageGenerator(asset: source.asset)
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 320, height: 180)
            generator.requestedTimeToleranceAfter = .zero
            var collected = [CGImage]()
            for i in 0..<4 {
                try Task.checkCancellation()
                collected.append(try await generator.image(at: .ms(mark(i))).image)
            }
            try Task.checkCancellation()
            frames = collected
        } catch { /* The original can still be opened without a strip. */ }
    }

    private func stamp(_ ms: Int) -> String {
        if duration < 10_000 { return String(format: "%.2fs", Double(ms) / 1000) }
        return String(format: "%d:%02d", ms / 60000, (ms / 1000) % 60)
    }
}
