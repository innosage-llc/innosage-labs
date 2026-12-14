package co.innosage.recorderinterview;

import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** One monotonic stop per segment. The timer retains only its own recording. */
final class CameraDeadline {
    private static final ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, task -> {
        Thread thread = new Thread(task, "recorder-camera-cutoff");
        thread.setDaemon(true);
        return thread;
    });
    static { timer.setRemoveOnCancelPolicy(true); }

    static long remaining(long elapsedMs) {
        return SessionTimeline.CAPTURE_LIMIT_MS - SessionTimeline.captureMillis(elapsedMs);
    }

    // CameraX's encoded-duration limit alone does not account for re-arming
    // latency. Recording.stop() is idempotent, including after Finalize.
    static ScheduledFuture<?> arm(long elapsedMs, Runnable stop) {
        return timer.schedule(stop, remaining(elapsedMs), TimeUnit.MILLISECONDS);
    }
}
