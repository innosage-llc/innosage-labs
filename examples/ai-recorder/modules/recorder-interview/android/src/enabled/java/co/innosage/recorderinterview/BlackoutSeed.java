package co.innosage.recorderinterview;

import java.util.List;

/** An encoder-only black tail, never part of the interview clock or the published MP4. */
final class BlackoutSeed {
    static final long LENGTH_MS = 1_500L;
    private static final long SETTLE_MS = 333L;
    private final long takeEndMs;

    private BlackoutSeed(long takeEndMs) { this.takeEndMs = takeEndMs; }

    static BlackoutSeed plan(long durationMs, List<SessionTimeline.Part> parts) {
        for (var part : parts) if (part.black()) return new BlackoutSeed(durationMs);
        return null;
    }

    long startUs() { return (takeEndMs + SETTLE_MS) * 1000L; }
    long endUs() { return (takeEndMs + LENGTH_MS) * 1000L; }
    boolean contains(long presentationUs) { return presentationUs >= startUs() && presentationUs < endUs(); }
}
