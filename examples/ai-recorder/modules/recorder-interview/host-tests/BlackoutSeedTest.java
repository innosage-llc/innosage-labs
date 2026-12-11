package co.innosage.recorderinterview;

import java.io.File;
import java.util.List;

public final class BlackoutSeedTest {
    public static void main(String[] args) {
        // Both natural edges are shorter than one frame at the six-fps black input cadence.
        exercise(10_174, List.of(new SessionTimeline.Segment(new File("segment.mp4"), 5, 10_021)));
        exercise(2_001, List.of(new SessionTimeline.Segment(new File("short.mp4"), 1, 2_000)));
        exercise(12_555, List.of(new SessionTimeline.Segment(new File("a.mp4"), 0, 2_500),
                new SessionTimeline.Segment(new File("b.mp4"), 10_000, 12_555)));
        require(BlackoutSeed.plan(8_000, SessionTimeline.plan(8_000, List.of(
                new SessionTimeline.Segment(new File("continuous.mp4"), 0, 8_000)))) == null,
                "no padding for uninterrupted coverage with no gap");
        System.out.println("BlackoutSeedTest passed");
    }

    private static void exercise(long durationMs, List<SessionTimeline.Segment> clips) {
        var timeline = SessionTimeline.plan(durationMs, clips);
        var seed = BlackoutSeed.plan(durationMs, timeline);
        require(seed != null && seed.endUs() > seed.startUs(), "black gaps get a private runway");
        require(seed.startUs() >= durationMs * 1000L + 250_000L, "do not probe the transition");
        require(seed.endUs() - seed.startUs() >= 1_000_000L, "multiple independent candidates at 6fps");
        require(!seed.contains(durationMs * 1000L - 1) && !seed.contains(durationMs * 1000L),
                "never choose a camera sample, an existing gap or the transition");
        require(seed.contains(seed.startUs()) && seed.contains(seed.endUs() - 1) &&
                !seed.contains(seed.startUs() - 1) && !seed.contains(seed.endUs()), "half-open seed bounds");
        require(timeline.get(timeline.size() - 1).endMs == durationMs, "planning proof does not extend the take");
    }

    private static void require(boolean condition, String note) {
        if (!condition) throw new AssertionError(note);
    }
}
