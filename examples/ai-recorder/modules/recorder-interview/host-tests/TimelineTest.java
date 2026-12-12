package co.innosage.recorderinterview;

import java.io.File;
import java.util.List;

public final class TimelineTest {
    static void check(boolean pass, String rule) { if (!pass) throw new AssertionError(rule); }

    public static void main(String[] args) {
        var a = new SessionTimeline.Segment(new File("a.mp4"), 20, 4000);
        var b = new SessionTimeline.Segment(new File("b.mp4"), 8000, 11990);
        var pieces = SessionTimeline.plan(12000, List.of(b, a));
        check(pieces.size() == 5, "initial, intersegment, and trailing black");
        check(pieces.get(0).black() && pieces.get(0).durationMs() == 20, "initial black");
        check(!pieces.get(1).black() && pieces.get(1).durationMs() == 3980, "A unchanged");
        check(pieces.get(2).black() && pieces.get(2).startMs == 4000 && pieces.get(2).durationMs() == 4000, "known pause preserved");
        check(pieces.get(3).file.equals(b.file) && pieces.get(3).startMs == 8000, "B begins after real pause");
        check(pieces.get(4).black() && pieces.get(4).durationMs() == 10, "tail recorded as black");
        check(pieces.stream().mapToLong(SessionTimeline.Part::durationMs).sum() == 12000, "no timeline change");
        var overlap = SessionTimeline.plan(1000, List.of(
            new SessionTimeline.Segment(new File("a"), 0, 500),
            new SessionTimeline.Segment(new File("b"), 450, 1400)));
        check(overlap.get(1).sourceOffsetMs == 50 && overlap.get(1).durationMs() == 500, "clip overlaps and out-of-session footage");
        var entirelyBlack = SessionTimeline.plan(2000, List.of());
        check(entirelyBlack.size() == 1 && entirelyBlack.get(0).black() && entirelyBlack.get(0).durationMs() == 2000, "no camera still has full timeline");
        var gate = new CameraGate();
        check(gate.open(false) < 0, "not while background");
        int opening = gate.open(true);
        check(gate.accepts(opening), "only new opening accepted");
        gate.stop();
        check(!gate.accepts(opening) && gate.open(true) < 0, "no late callback or reopen until closed");
        gate.closed();
        int next = gate.open(true);
        check(gate.accepts(next) && next != opening, "explicit resume uses a new generation");
        System.out.println("Timeline/camera gate: all 13 assertions passed");
    }
}
