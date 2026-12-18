package co.innosage.recorderinterview;

import java.io.File;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

final class SessionTimeline {
    // The scheduling clock may stop during deep sleep. Every producer uses the same
    // elapsed-realtime cutoff, irrespective of when Android next dispatches a tick.
    static final long CAPTURE_LIMIT_MS = 90 * 60_000L;
    // Bytes still needed beyond the existing private PCM/CameraX source files.
    // The black-only mux adds AAC scratch + compact static AVC. The mixed lane can
    // hold 2 MP4s concurrently (7+5 Mbps targets), with a possible intra retry.
    // This is conservative admission, NOT a guarantee: codecs may exceed targets,
    // and other apps can fill the disk. The commit path must remain atomic on ENOSPC.
    static long exportReserve(long millis, boolean mixed) {
        long seconds = (captureMillis(millis) + 999) / 1000;
        return 128L * 1024 * 1024 + seconds * (mixed ? 3_000_000L : 48_000L);
    }
    static boolean hasBackgroundMicDisclosure(int apiLevel, boolean notificationInDrawer) {
        // Android 13+ lists the foreground service in Active apps even when POST_NOTIFICATIONS
        // or the channel is disabled. Earlier releases require the drawer disclosure in this mode.
        // The microphone service must always post its notification to startForeground regardless.
        return apiLevel >= 33 || notificationInDrawer;
    }
    static boolean keepLiveMicInBackground(boolean capturing, boolean micArmed, boolean confirmedLive,
                                       boolean grantedMic, boolean visibleMicService) {
        return capturing && micArmed && confirmedLive && grantedMic && visibleMicService;
    }
    static final int AUDIO_RATE = 48_000;
    static final int LIVE_BUFFER_FRAMES = AUDIO_RATE / 2;

    // A blocking read (including the first) must still fit inside the
    // requested mono buffer. Once the writer falls farther behind, blindly
    // appending can put late speech into a gap and a padded WAV can hide it.
    static boolean livePcmContinuous(long written, long nowMs) {
        return captureSamples(nowMs) - written <= LIVE_BUFFER_FRAMES;
    }

    static long captureMillis(long elapsedMs) {
        return Math.min(CAPTURE_LIMIT_MS, Math.max(0, elapsedMs));
    }

    static long captureSamples(long elapsedMs) {
        return captureMillis(elapsedMs) * AUDIO_RATE / 1000;
    }

    // An intentional mute, Stop or cutoff invalidates an outstanding read.
    // A failure on a still-live input, even a prompt one, is not silence.
    static boolean failedLiveRead(int count, long written, long nowMs, boolean sameRequest, boolean stopping) {
        return sameRequest && !stopping && nowMs < CAPTURE_LIMIT_MS
                && (count <= 0 || !livePcmContinuous(written, nowMs));
    }

    // Only accepted AudioRecord samples count. Padding, muted intervals and
    // an open microphone with no reads cannot establish a valid black take.
    static final class MicEvidence {
        private long firstSample = Long.MAX_VALUE;
        void accept(long offset, int count) {
            if (count > 0 && offset >= 0) firstSample = Math.min(firstSample, offset);
        }
        boolean included(long durationMs) { return firstSample < captureSamples(durationMs); }
    }

    static Segment capturedClip(File file, long startMs, long recordedMs, long cutMs) {
        long endMs = Math.min(captureMillis(cutMs), startMs + recordedMs);
        return startMs >= 0 && startMs < endMs ? new Segment(file, startMs, endMs) : null;
    }

    // A cut stamped after dispatch cannot explain an interrupted source,
    // even if both operations happen in the same elapsed millisecond.
    static boolean requestedCut(long dispatchedAt, long cutAtDispatch) {
        return dispatchedAt >= CAPTURE_LIMIT_MS || (cutAtDispatch >= 0 && cutAtDispatch <= dispatchedAt);
    }

    enum MissingCause { SKIPPED_BEFORE_START, CANCELLED_PENDING, START_FAILED, HARDWARE_FAILED, STORAGE_FAILED, FINALIZE_FAILED }
    enum MissingSegment { KEEP_PRIVATE, FINISH, PAUSED }

    static MissingCause emptyFinalization(boolean noValidData, boolean cancelledPending, long start,
            long dispatchedAt, long cut) {
        return noValidData && cancelledPending && start < 0 && requestedCut(dispatchedAt, cut)
                ? MissingCause.CANCELLED_PENDING : MissingCause.FINALIZE_FAILED;
    }

    // Only a proven empty re-arm or a cancelled first toggle from black may be omitted. Neither the order of the stop
    // tick and the worker callback nor a late handle can discard the earlier
    // verified camera parts. A started writer with zero valid frames is still
    // a failed capture: never announce that gap as an ordinary privacy pause.
    static MissingSegment missingSegment(List<Segment> prior, MissingCause cause, long bytes, long recordedMs,
            long elapsed, long cut) {
        return missingSegment(prior, cause, bytes, recordedMs, elapsed, cut, false);
    }

    static MissingSegment missingSegment(List<Segment> prior, MissingCause cause, long bytes, long recordedMs,
            long elapsed, long cut, boolean startedBlack) {
        // Never infer intent from a cut stamped by error handling, nor from
        // the UI clock after a delayed exception. Only the producer can say
        // that an explicit cut/deadline prevented activation.
        boolean cancelled = cause == MissingCause.SKIPPED_BEFORE_START || cause == MissingCause.CANCELLED_PENDING;
        if (!cancelled || (!startedBlack && prior.isEmpty()) || bytes != 0 || recordedMs != 0) {
            return MissingSegment.KEEP_PRIVATE;
        }
        if (elapsed >= CAPTURE_LIMIT_MS) return MissingSegment.FINISH;
        // Without a deadline or a user/lifecycle cut this was an unexpected
        // start failure, not an authorized camera-off interval.
        return cut == Long.MAX_VALUE ? MissingSegment.KEEP_PRIVATE : MissingSegment.PAUSED;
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
