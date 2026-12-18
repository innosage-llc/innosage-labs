package co.innosage.recorderinterview;

import co.innosage.recorderinterview.SessionTimeline.MissingCause;
import java.io.File;
import java.util.List;

public final class TimelineTest {
    static void check(boolean pass, String rule) { if (!pass) throw new AssertionError(rule); }

    private static final long LIMIT = SessionTimeline.CAPTURE_LIMIT_MS;
    private static void writerAdmission() throws Exception {
        var tasks = new CameraDeadline.WriterTasks();
        var clock = new java.util.concurrent.atomic.AtomicLong(LIMIT - 5000);
        var before = new CameraDeadline(clock.get());
        check(!tasks.start(before, clock::get, remaining -> {
            clock.set(LIMIT + 1);
            before.stop();
            return () -> { throw new AssertionError("submitted after pre-start cutoff"); };
        }), "a cut at the last preparation boundary prevents start");

        clock.set(LIMIT - 5000);
        var delayed = new CameraDeadline(clock.get());
        var cancelled = new java.util.concurrent.atomic.AtomicBoolean();
        var wrote = new java.util.concurrent.atomic.AtomicBoolean();
        var serviced = new java.util.concurrent.CountDownLatch(1);
        check(tasks.start(delayed, clock::get, budget -> {
            if (budget == 5000) clock.set(LIMIT - 1000);
            return () -> {
                check(budget <= 1000, "a slow preparation cannot leave the old five-second budget");
                tasks.execute(() -> {
                    if (!cancelled.get()) wrote.set(true);
                    serviced.countDown();
                });
                // CameraX has queued activation; start has not returned a handle.
                clock.set(LIMIT + 1);
                delayed.stop();
                return () -> cancelled.set(true);
            };
        }), "writer admission attempted");
        check(serviced.await(2, java.util.concurrent.TimeUnit.SECONDS) && cancelled.get() && !wrote.get(),
                "late attachment cancels a pending writer before it can emit a picture");

        // Attach in time. A blocked executor can resume after expiry even
        // when the independent timer has not had a chance to run yet.
        var queued = new CameraDeadline(1);
        var stops = new java.util.concurrent.atomic.AtomicInteger();
        var drained = new java.util.concurrent.CountDownLatch(1);
        clock.set(LIMIT - 5000);
        check(tasks.start(queued, clock::get, budget -> () -> stops::incrementAndGet),
                "a pending writer has a timely handle");
        check(!queued.closed() && stops.get() == 0, "attached while still in budget");
        clock.set(LIMIT);
        tasks.execute(() -> {
            if (stops.get() != 1) wrote.set(true);
            drained.countDown();
        });
        check(drained.await(2, java.util.concurrent.TimeUnit.SECONDS) && !wrote.get() && queued.closed(),
                "queued activation observes expiry before CameraX can write; cleanup still drains");
        check(queued.cancelledBeforeActivation() && delayed.cancelledBeforeActivation(),
                "both delayed-queue and delayed-handle cancellations have proof before activation");
        queued.stop();
        check(stops.get() == 1, "no double cancellation after the timer catches up");
    }

    private static void micEvidence() {
        var input = new SessionTimeline.MicEvidence();
        check(!input.included(LIMIT), "failed startup with only padding cannot save a black take");
        input.accept(0, 0);
        check(!input.included(1000), "empty reads are not mic input");
        input.accept(SessionTimeline.captureSamples(500), 960);
        check(!input.included(500), "a block trimmed away at stop cannot authorize a black take");
        check(input.included(501), "a retained mic sample counts even when the signal itself is silent");
    }

    public static void main(String[] args) throws Exception {
        micEvidence();
        check(LIMIT == 90 * 60_000L && SessionTimeline.captureMillis(61 * 60_000L) == 61 * 60_000L,
                "a one-hour mic take must not be silently truncated");
        check(SessionTimeline.hasBackgroundMicDisclosure(33, false)
                && SessionTimeline.hasBackgroundMicDisclosure(36, false)
                && SessionTimeline.hasBackgroundMicDisclosure(32, true)
                && !SessionTimeline.hasBackgroundMicDisclosure(32, false)
                && !SessionTimeline.hasBackgroundMicDisclosure(29, false),
                "drawer opt-out has separate foreground disclosure only on Android 13+");
        for (int bits = 0; bits < 32; bits++) {
            check(SessionTimeline.keepLiveMicInBackground((bits & 1)!=0, (bits & 2)!=0, (bits & 4)!=0,
                    (bits & 8)!=0, (bits & 16)!=0) == (bits == 31),
                    "every background condition is required (mute, permission denial and pending start fail closed)");
        }
        check(SessionTimeline.exportReserve(3600_000, true) > 10_000_000_000L
                && SessionTimeline.exportReserve(3600_000, false) < 400_000_000L
                && SessionTimeline.exportReserve(Long.MAX_VALUE,true) == SessionTimeline.exportReserve(LIMIT,true),
                "bounded and mode-specific on-disk export reserve");
        check(CameraDeadline.remaining(0) == LIMIT && CameraDeadline.remaining(LIMIT - 5000) == 5000
                && CameraDeadline.remaining(LIMIT + 5000) == 0, "resume uses only the original remaining budget");
        var stopped = new java.util.concurrent.CountDownLatch(1);
        var stale = new java.util.concurrent.atomic.AtomicBoolean();
        var old = CameraDeadline.arm((LIMIT - 500), () -> stale.set(true));
        old.cancel(false);
        var now = CameraDeadline.arm((LIMIT - 35), stopped::countDown);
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
        expiry.attach(stopCalls::incrementAndGet, (LIMIT + 8));
        check(expiry.closed() && stopCalls.get() == 2, "late start after deadline needs no UI callback");
        var running = new CameraDeadline(LIMIT - 40);
        var cut = new java.util.concurrent.CountDownLatch(1);
        running.attach(cut::countDown, (LIMIT - 35));
        check(cut.await(2, java.util.concurrent.TimeUnit.SECONDS) && running.closed(),
                "pre-armed deadline stops the attached writer on a blocked UI");
        // Start dispatched at 360ms, UI receives it only after the full duration.
        var delayed = SessionTimeline.capturedClip(new File("delayed"), 360, (LIMIT + 10), (LIMIT + 530));
        check(delayed != null && delayed.startMs == 360 && delayed.endMs == LIMIT,
                "queued Start retains real footage up to the elapsed deadline");
        check(SessionTimeline.capturedClip(new File("late"), (LIMIT + 10), 500, (LIMIT + 510)) == null,
                "a timestamp beyond the cut cannot authorize even one picture");

        var entry = new CameraGate();
        check(entry.canBegin(false, true) && !entry.canBegin(false, false), "mic-only start before opt-in");
        entry.open(true);
        check(!entry.canBegin(false, true) && entry.canBegin(true, false), "wait for a requested preview");
        entry.stop();
        check(!entry.canBegin(false, true), "wait for confirmed shutdown");
        entry.closed();
        check(entry.canBegin(false, true), "off after previewing");
        check(SessionTimeline.missingSegment(List.of(), MissingCause.CANCELLED_PENDING, 0, 0, 5001, 5000, true)
                == SessionTimeline.MissingSegment.PAUSED, "cancel first camera toggle on a black take");
        check(SessionTimeline.missingSegment(List.of(), MissingCause.HARDWARE_FAILED, 0, 0, 5001, 5000, true)
                == SessionTimeline.MissingSegment.KEEP_PRIVATE, "actual camera fault is never an intentional gap");

        writerAdmission();
        var a = new SessionTimeline.Segment(new File("a.mp4"), 20, 4000);
        var b = new SessionTimeline.Segment(new File("b.mp4"), 8000, 11990);
        for (long cutMs : new long[] { Long.MAX_VALUE, LIMIT }) {
            // Even when failure has caused the UI to stamp a cut, or the
            // callback runs after the deadline, it cannot become a skip.
            for (var failure : List.of(MissingCause.START_FAILED, MissingCause.STORAGE_FAILED, MissingCause.FINALIZE_FAILED)) {
                for (long delivered : new long[] { (LIMIT - 1), (LIMIT + 1) }) {
                    check(SessionTimeline.missingSegment(List.of(a), failure, 0, 0, delivered, cutMs)
                            == SessionTimeline.MissingSegment.KEEP_PRIVATE, "failed re-arm never becomes a skip: " + failure);
                }
                check(SessionTimeline.missingSegment(List.of(a), failure, 0, 0, 5001, 5000)
                        == SessionTimeline.MissingSegment.KEEP_PRIVATE, "failure-induced cut is not a privacy pause");
            }
            // The 250 ms tick can run before or after the worker skips a re-arm.
            check(SessionTimeline.missingSegment(List.of(a), MissingCause.SKIPPED_BEFORE_START, 0, 0, (LIMIT + 1), cutMs)
                    == SessionTimeline.MissingSegment.FINISH, "deadline skip never poisons prior footage");
            var retained = SessionTimeline.plan(LIMIT, List.of(a));
            check(retained.get(1).file == a.file && retained.get(2).black() && retained.get(2).startMs == 4000
                    && retained.get(2).endMs == LIMIT, "retain A, with a black tail through cutoff");
            check(SessionTimeline.missingSegment(List.of(), MissingCause.SKIPPED_BEFORE_START, 0, 0, (LIMIT + 1), cutMs)
                    == SessionTimeline.MissingSegment.KEEP_PRIVATE, "no valid video never becomes a black success");
            check(SessionTimeline.missingSegment(List.of(a), MissingCause.FINALIZE_FAILED, 0, 0, (LIMIT + 1), cutMs)
                    == SessionTimeline.MissingSegment.KEEP_PRIVATE, "a started writer with zero valid data cannot commit");
            check(SessionTimeline.missingSegment(List.of(a), MissingCause.SKIPPED_BEFORE_START, 42, 0, (LIMIT + 1), cutMs)
                    == SessionTimeline.MissingSegment.KEEP_PRIVATE, "unverified bytes cannot be treated as an empty skip");
        }
        check(SessionTimeline.missingSegment(List.of(a), MissingCause.SKIPPED_BEFORE_START, 0, 0, 5001, 5000) == SessionTimeline.MissingSegment.PAUSED,
                "a user pause during a re-arm before the limit does not end the interview");
        check(SessionTimeline.missingSegment(List.of(a), MissingCause.SKIPPED_BEFORE_START, 0, 0, 5001, Long.MAX_VALUE)
                == SessionTimeline.MissingSegment.KEEP_PRIVATE, "unexpected start failure is not a deadline skip");
        check(SessionTimeline.missingSegment(List.of(a), MissingCause.HARDWARE_FAILED, 0, 0, 5001, 5000)
                == SessionTimeline.MissingSegment.KEEP_PRIVATE, "same worker ordering as Pause, but a hardware fault");
        check(SessionTimeline.missingSegment(List.of(a), MissingCause.STORAGE_FAILED, 8192, 2000, 8000, 8000)
                == SessionTimeline.MissingSegment.KEEP_PRIVATE,
                "a readable two-second prefix and matching statistics cannot prove an eight-second take");
        // Both events happened at 41 ms, before the minimum output duration.
        // The first callback is delivered after Stop but dispatched before it.
        long actualCut = Long.MAX_VALUE;
        long beforeStop = actualCut;
        actualCut = 41;
        long afterStop = actualCut;
        check(!SessionTimeline.requestedCut(41, beforeStop) && SessionTimeline.requestedCut(41, afterStop)
                && !SessionTimeline.requestedCut(41, Math.max(100, actualCut)),
                "callback ordering is independent of the minimum MP4 duration and rounded clock");
        check(SessionTimeline.emptyFinalization(true, true, -1, 41, beforeStop) == MissingCause.FINALIZE_FAILED
                && SessionTimeline.emptyFinalization(true, true, -1, 41, afterStop) == MissingCause.CANCELLED_PENDING,
                "a later cut cannot excuse an earlier empty finalization in the same millisecond");
        long firstBlock = SessionTimeline.captureSamples(20);
        // The first 20 ms of PCM is good. A prompt ERROR_DEAD_OBJECT
        // (-6) or empty blocking read is not a deliberate silence interval.
        for (int count : new int[]{-6, 0}) {
            check(SessionTimeline.failedLiveRead(count, firstBlock, 40, true, false),
                    "unexpected live read failure must not become a normal padded WAV");
            check(!SessionTimeline.failedLiveRead(count, firstBlock, 40, false, false),
                    "mute supersedes the in-flight read");
            check(!SessionTimeline.failedLiveRead(count, firstBlock, 40, true, true),
                    "Stop supersedes the in-flight read");
            check(!SessionTimeline.failedLiveRead(count, firstBlock, LIMIT, true, false),
                    "expiry discards an in-flight read");
        }
        check(!SessionTimeline.failedLiveRead(960, firstBlock, 40, true, false)
                && SessionTimeline.failedLiveRead(960, firstBlock, 2040, true, false),
                "ordinary live PCM passes, a discontinuity remains terminal");
        check(SessionTimeline.livePcmContinuous(0, 20) && SessionTimeline.livePcmContinuous(firstBlock, 520)
                && !SessionTimeline.livePcmContinuous(firstBlock, 521)
                && !SessionTimeline.livePcmContinuous(0, 2000), "bound first and subsequent live reads by audio capacity");
        long speechMarker = -1;
        if (SessionTimeline.livePcmContinuous(firstBlock, 2040)) speechMarker = firstBlock;
        check(speechMarker == -1 && SessionTimeline.livePcmContinuous(SessionTimeline.captureSamples(2020), 2040),
                "never place speech at 20 ms after a two-second stall; an explicit re-arm anchors at 2020 ms");
        check(!SessionTimeline.requestedCut(6000, Long.MAX_VALUE) && !SessionTimeline.requestedCut(6000, 6001)
                && SessionTimeline.requestedCut(6000, 6000) && SessionTimeline.requestedCut(LIMIT, Long.MAX_VALUE),
                "source-inactive requires a pre-existing cut or deadline, not a later error callback");
        var noStart = SessionTimeline.emptyFinalization(true, true, -1, (LIMIT + 1), Long.MAX_VALUE);
        check(noStart == MissingCause.CANCELLED_PENDING
                && SessionTimeline.missingSegment(List.of(a), noStart, 0, 0, (LIMIT + 2), Long.MAX_VALUE)
                    == SessionTimeline.MissingSegment.FINISH
                && SessionTimeline.missingSegment(List.of(a), noStart, 1, 0, (LIMIT + 2), Long.MAX_VALUE)
                    == SessionTimeline.MissingSegment.KEEP_PRIVATE
                && SessionTimeline.missingSegment(List.of(), noStart, 0, 0, (LIMIT + 2), Long.MAX_VALUE)
                    == SessionTimeline.MissingSegment.KEEP_PRIVATE, "retain prior clip only after proven empty cancellation");
        check(SessionTimeline.emptyFinalization(true, true, -1, 6500, 6400) == MissingCause.CANCELLED_PENDING
                && SessionTimeline.emptyFinalization(true, true, 6100, 6500, 6400) == MissingCause.FINALIZE_FAILED
                && SessionTimeline.emptyFinalization(true, false, -1, 6500, 6400) == MissingCause.FINALIZE_FAILED
                && SessionTimeline.emptyFinalization(false, true, -1, 6500, 6400) == MissingCause.FINALIZE_FAILED
                && SessionTimeline.emptyFinalization(true, true, -1, 6300, 6400) == MissingCause.FINALIZE_FAILED,
                "no empty skip for an admitted recording, different fault or late cut");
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
        System.out.println("Timeline/camera gate: all assertions passed");
    }
}
