package co.innosage.recorderinterview;

import java.lang.ref.WeakReference;

/**
 * Main-thread transfer of an explicitly stopped take. CameraX and the WAV writer
 * finish independently of the Activity. Never hold the next Activity alive, start
 * a new export, or make an unfinished set of sources visible as a Library item.
 */
final class StopHandoff {
    interface Receiver { void acceptStop(StopHandoff take); }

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
