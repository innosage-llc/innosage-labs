package co.innosage.recorderinterview;

import java.io.File;
import java.util.List;

public final class TimelineTest {
    static void check(boolean pass, String rule) { if (!pass) throw new AssertionError(rule); }

    public static void main(String[] args) throws Exception {
        check(CameraDeadline.remaining(0) == 300_000 && CameraDeadline.remaining(295_000) == 5000
                && CameraDeadline.remaining(305_000) == 0, "resume uses only the original remaining budget");
        var stopped = new java.util.concurrent.CountDownLatch(1);
        var stale = new java.util.concurrent.atomic.AtomicBoolean();
        var old = CameraDeadline.arm(299_500, () -> stale.set(true));
        old.cancel(false);
        var now = CameraDeadline.arm(299_965, stopped::countDown);
        // Hold the caller (the UI callback thread) through the deadline.
        now.get(2, java.util.concurrent.TimeUnit.SECONDS);
        check(stopped.getCount() == 0 && old.isCancelled() && !stale.get(),
                "independent cutoff stops only this recording while the caller is blocked");

        var stopCalls = new java.util.concurrent.atomic.AtomicInteger();
        var lateHandle = new CameraDeadline(1);
        lateHandle.stop();
        lateHandle.attach(stopCalls::incrementAndGet, 20);
        lateHandle.stop();
        check(stopCalls.get() == 1, "a late handle after Pause must stop immediately and exactly once");
        var expiry = new CameraDeadline(10);
        expiry.attach(stopCalls::incrementAndGet, 300_008);
        check(expiry.closed() && stopCalls.get() == 2, "late start after deadline needs no UI callback");
        var running = new CameraDeadline(299_960);
        var cut = new java.util.concurrent.CountDownLatch(1);
        running.attach(cut::countDown, 299_965);
        check(cut.await(2, java.util.concurrent.TimeUnit.SECONDS) && running.closed(),
                "pre-armed deadline stops the attached writer on a blocked UI");
        // Start dispatched at 360ms, UI receives it only after the full duration.
        var delayed = SessionTimeline.capturedClip(new File("delayed"), 360, 300_010, 300_530);
        check(delayed != null && delayed.startMs == 360 && delayed.endMs == 300_000,
                "queued Start retains real footage up to the elapsed deadline");
        check(SessionTimeline.capturedClip(new File("late"), 300_010, 500, 300_510) == null,
                "a timestamp beyond the cut cannot authorize even one picture");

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
        System.out.println("Timeline/camera gate: all 20 assertions passed");
    }
}
