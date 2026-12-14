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

    private final ScheduledFuture<?> scheduled;
    private boolean closed;
    private Runnable stopRecording;

    // Arm before CameraX can begin writing. Pause, Stop or expiry can race
    // prepare/start. Whichever arrives first, the handle is closed exactly once.
    CameraDeadline(long elapsedMs) {
        scheduled = arm(elapsedMs, this::stop);
    }

    synchronized boolean closed() { return closed; }

    void attach(Runnable stop, long elapsedMs) {
        synchronized (this) {
            if (!closed && remaining(elapsedMs) > 0) {
                stopRecording = stop;
                return;
            }
            closed = true;
        }
        scheduled.cancel(false);
        stop.run();
    }

    void stop() {
        Runnable handle;
        synchronized (this) {
            if (closed) return;
            closed = true;
            handle = stopRecording;
            stopRecording = null;
        }
        // Expiry can race with constructor assignment for a zero-length budget.
        if (scheduled != null) scheduled.cancel(false);
        if (handle != null) handle.run();
    }

    static long remaining(long elapsedMs) {
        return SessionTimeline.CAPTURE_LIMIT_MS - SessionTimeline.captureMillis(elapsedMs);
    }

    // CameraX's encoded-duration limit alone does not account for re-arming
    // latency. Recording.stop() is idempotent, including after Finalize.
    static ScheduledFuture<?> arm(long elapsedMs, Runnable stop) {
        return timer.schedule(stop, remaining(elapsedMs), TimeUnit.MILLISECONDS);
    }
}
