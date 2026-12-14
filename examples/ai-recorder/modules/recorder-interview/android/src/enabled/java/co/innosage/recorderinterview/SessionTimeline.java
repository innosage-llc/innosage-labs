package co.innosage.recorderinterview;

import java.io.File;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

final class SessionTimeline {
    // The scheduling clock may stop during deep sleep. Every producer uses the same
    // elapsed-realtime cutoff, irrespective of when Android next dispatches a tick.
    static final long CAPTURE_LIMIT_MS = 5 * 60_000L;
    static final int AUDIO_RATE = 48_000;

    static long captureMillis(long elapsedMs) {
        return Math.min(CAPTURE_LIMIT_MS, Math.max(0, elapsedMs));
    }

    static long captureSamples(long elapsedMs) {
        return captureMillis(elapsedMs) * AUDIO_RATE / 1000;
    }

    static Segment capturedClip(File file, long startMs, long recordedMs, long cutMs) {
        long endMs = Math.min(captureMillis(cutMs), startMs + recordedMs);
        return startMs >= 0 && startMs < endMs ? new Segment(file, startMs, endMs) : null;
    }

    enum MissingCause { SKIPPED_BEFORE_START, START_FAILED, STORAGE_FAILED, FINALIZE_FAILED }
    enum MissingSegment { KEEP_PRIVATE, FINISH, PAUSED }

    // Only an empty re-arm may be omitted. Neither the order of the stop
    // tick and the worker callback nor a late handle can discard the earlier
    // verified camera parts. A started writer with zero valid frames is still
    // a failed capture: never announce that gap as an ordinary privacy pause.
    static MissingSegment missingSegment(List<Segment> prior, MissingCause cause, long bytes, long recordedMs,
            long elapsed, long cut) {
        // Never infer intent from a cut stamped by error handling, nor from
        // the UI clock after a delayed exception. Only the producer can say
        // that an explicit cut/deadline prevented the call to start().
        if (cause != MissingCause.SKIPPED_BEFORE_START || prior.isEmpty() || bytes != 0 || recordedMs != 0) {
            return MissingSegment.KEEP_PRIVATE;
        }
        if (elapsed >= CAPTURE_LIMIT_MS) return MissingSegment.FINISH;
        // Without a deadline or a user/lifecycle cut this was an unexpected
        // start failure, not an authorized camera-off interval.
        return cut == Long.MAX_VALUE ? MissingSegment.KEEP_PRIVATE : MissingSegment.PAUSED;
    }

    // Only for CameraX's insufficient-storage outcome. The container's
    // duration can outlive its readable video. Accept at most the final
    // sample's own frame period and use PTS extrema, not decode order.
    static final class VideoCoverage {
        private final long requiredUs, durationUs, frameUs;
        private long first = Long.MAX_VALUE, last = -1;
        private int samples;

        VideoCoverage(long requiredMs, long durationUs, int fps) {
            this.requiredUs = requiredMs * 1000;
            this.durationUs = durationUs;
            this.frameUs = (1_000_000L + fps - 1) / fps;
        }

        void add(long ptsUs) {
            first = Math.min(first, ptsUs);
            last = Math.max(last, ptsUs);
            samples++;
        }

        boolean complete() {
            return requiredUs > 0 && durationUs >= requiredUs && samples >= 2
                    && first >= 0 && first < frameUs && last > first && last <= durationUs
                    && last - first >= requiredUs - frameUs;
        }
    }

    static final class Segment {
        final File file;
        final long startMs, endMs;
        Segment(File file, long startMs, long endMs) {
            this.file = file; this.startMs = startMs; this.endMs = endMs;
        }
    }

    static final class Part {
        final File file; // null is generated black, never a sampled frame
        final long startMs, endMs, sourceOffsetMs;
        Part(File file, long startMs, long endMs, long sourceOffsetMs) {
            this.file = file; this.startMs = startMs; this.endMs = endMs;
            this.sourceOffsetMs = sourceOffsetMs;
        }
        boolean black() { return file == null; }
        long durationMs() { return endMs - startMs; }
    }

    static List<Part> plan(long endMs, List<Segment> recordings) {
        if (endMs <= 0) throw new IllegalArgumentException("Expected positive elapsed time");
        var ordered = new ArrayList<>(recordings);
        ordered.sort(Comparator.comparingLong(s -> s.startMs));
        var output = new ArrayList<Part>();
        long cursor = 0;
        for (Segment segment : ordered) {
            long from = Math.max(cursor, segment.startMs);
            long to = Math.min(endMs, segment.endMs);
            if (from >= to) continue;
            if (cursor < from) output.add(new Part(null, cursor, from, 0));
            output.add(new Part(segment.file, from, to, from - segment.startMs));
            cursor = to;
        }
        if (cursor < endMs) output.add(new Part(null, cursor, endMs, 0));
        return output;
    }
}
