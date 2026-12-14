package co.innosage.recorderinterview;

import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantReadWriteLock;
import java.util.function.LongFunction;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/** One monotonic stop per segment. The timer retains only its own recording. */
final class CameraDeadline {
    private static final ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, task -> {
        Thread thread = new Thread(task, "recorder-camera-cutoff");
        thread.setDaemon(true);
        return thread;
    });
    static { timer.setRemoveOnCancelPolicy(true); }

    /**
     * CameraX 1.5.1 posts activation to Recorder's executor; stop() can cancel
     * a pending recording before that activation runs. Hold only this writer's
     * tasks until its handle is attached to the deadline, or cancelled. No
     * main-thread lock, detached timer or promise of real-time sensor closure.
     */
    static final class WriterTasks implements Executor {
        private static final Executor pool = Executors.newFixedThreadPool(4, task -> {
            Thread thread = new Thread(task, "recorder-camera-worker");
            thread.setDaemon(true);
            return thread;
        });
        private final ReentrantReadWriteLock admission = new ReentrantReadWriteLock(true);

        // Published to readers by admission's write lock. Recorder may
        // queue activation well before a worker becomes runnable.
        private Runnable beforeWork = () -> {};

        @Override public void execute(Runnable task) {
            pool.execute(() -> {
                var read = admission.readLock();
                read.lock();
                try {
                    beforeWork.run();
                    // CameraX also dispatches its own cleanup here. Cancel
                    // pending activation, never drop or reorder its tasks.
                    task.run();
                }
                finally { read.unlock(); }
            });
        }

        // Called only on the independent start worker, never on CameraX or
        // main. prepare() binds immutable duration options. Refresh any stale
        // budget; a slow first preparation must not extend a late resume.
        boolean start(CameraDeadline deadline, LongSupplier clock, LongFunction<Supplier<Runnable>> prepare) {
            var barrier = admission.writeLock();
            barrier.lock();
            try {
                for (long reserve : new long[] {0, 1, 5, 33}) {
                    long left = remaining(clock.getAsLong());
                    if (left == 0 || deadline.closed()) return false;
                    long budget = Math.max(1, left - reserve);
                    var invoke = prepare.apply(budget);
                    long available = remaining(clock.getAsLong());
                    if (available == 0 || deadline.closed()) return false;
                    if (budget > available) continue;
                    // Even if the caller is descheduled inside start(), no
                    // activation task can run until a late handle is stopped.
                    Runnable stop = invoke.get();
                    deadline.attach(stop, clock.getAsLong());
                    beforeWork = () -> deadline.beforeWorker(clock);
                    return true;
                }
                throw new IllegalStateException("Camera preparation missed its duration budget");
            } finally { barrier.unlock(); }
        }
    }

    private final ScheduledFuture<?> scheduled;
    private boolean closed;
    private boolean admittedWork, cancelledBeforeWork;
    private Runnable stopRecording;

    // Arm before CameraX can begin writing. Pause, Stop or expiry can race
    // prepare/start. Whichever arrives first, the handle is closed exactly once.
    CameraDeadline(long elapsedMs) {
        scheduled = arm(elapsedMs, this::stop);
    }

    synchronized boolean closed() { return closed; }
    synchronized boolean cancelledBeforeActivation() { return cancelledBeforeWork; }

    void attach(Runnable stop, long elapsedMs) {
        synchronized (this) {
            if (!closed && remaining(elapsedMs) > 0) {
                stopRecording = stop;
                return;
            }
            // Admission still holds the write lock. No activation was possible.
            cancelledBeforeWork = true;
            closed = true;
        }
        scheduled.cancel(false);
        stop.run();
    }

    // A delayed timer must not allow a queued Recorder to activate on
    // wake. Synchronize with cancellation all the way through stop() so
    // even the closed-but-not-yet-cancelled window cannot admit work.
    private synchronized void beforeWorker(LongSupplier clock) {
        if (!closed && remaining(clock.getAsLong()) == 0) stop();
        if (!closed) admittedWork = true;
    }

    synchronized void stop() {
        if (closed) return;
        closed = true;
        Runnable handle = stopRecording;
        stopRecording = null;
        // Expiry can race with constructor assignment for a zero-length budget.
        if (scheduled != null) scheduled.cancel(false);
        if (handle != null) {
            // Once any CameraX work was admitted we can no longer prove
            // activation was prevented. Never guess from an empty file alone.
            cancelledBeforeWork = !admittedWork;
            handle.run();
        }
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
