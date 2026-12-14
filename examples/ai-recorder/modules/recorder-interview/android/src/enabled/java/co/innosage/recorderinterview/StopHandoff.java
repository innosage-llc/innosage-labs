package co.innosage.recorderinterview;

import java.lang.ref.WeakReference;

/**
 * Main-thread transfer of an explicitly stopped take. CameraX and the WAV writer
 * finish independently of the Activity. Never hold the next Activity alive, start
 * a new export, or make an unfinished set of sources visible as a Library item.
 */
final class StopHandoff {
    interface Receiver { void acceptStop(StopHandoff take); }

    // A replacement React screen has no record of the old hook's ownership.
    // Leave its completion pending until Library has mounted with this exact ID;
    // ordinary snapshots, app resumes and stale callbacks cannot replay it.
    static final class Commit {
        final String id;
        final long durationMs;
        Commit(String id, long durationMs) { this.id = id; this.durationMs = durationMs; }
    }
    private static Commit pending;

    // An irrecoverable stop has no ready journal. Its first observer might
    // mount only after the original Activity and JS hook have both gone away.
    static final class Failure {
        final String id, message;
        Failure(String id, String message) { this.id = id; this.message = message; }
    }
    private static Failure failure;

    static synchronized void reportFailure(String id, String message) {
        failure = new Failure(id, message);
    }

    static synchronized Failure unclaimedFailure() { return failure; }

    static synchronized boolean claimFailure(String id) {
        if (failure == null || !failure.id.equals(id)) return false;
        failure = null;
        return true;
    }

    static synchronized void publish(String id, long durationMs) {
        failure = null;
        pending = new Commit(id, durationMs);
    }

    static synchronized Commit unclaimed() { return pending; }

    // Non-consuming read while React schedules navigation. If it unmounts
    // before Library commits, the next screen can still see the same item.
    static synchronized boolean hasCommit(String id) {
        return pending != null && pending.id.equals(id);
    }

    static synchronized boolean claim(String id) {
        if (!hasCommit(id)) return false;
        pending = null;
        return true;
    }

    final String id;
    final long durationMs;
    private WeakReference<Receiver> next = new WeakReference<>(null);
    private boolean finished, consumed;
    InterviewStore.Draft draft;
    boolean journaled, published;
    String note;

    StopHandoff(String id, long durationMs) {
        this.id = id;
        this.durationMs = durationMs;
    }

    void attach(Receiver receiver) {
        next = new WeakReference<>(receiver);
        deliver();
    }

    void detach(Receiver receiver) {
        if (next.get() == receiver) next.clear();
    }

    void complete(InterviewStore.Draft retained, boolean durable, boolean saved, String message) {
        if (finished) return;
        if (retained != null && (saved || !id.equals(retained.id) || durationMs != retained.durationMillis)) {
            throw new IllegalArgumentException("Mismatched stopped interview");
        }
        draft = retained;
        journaled = durable;
        published = saved;
        note = message;
        finished = true;
        deliver();
    }

    private void deliver() {
        Receiver receiver = next.get();
        if (receiver == null || !finished || consumed) return;
        consumed = true;
        next.clear();
        receiver.acceptStop(this);
    }
}
