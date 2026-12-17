package co.innosage.recorderinterview;

/** Main-thread latch: callback generation changes immediately on disable. */
final class CameraGate {
    private int generation;
    private boolean requested, closing;
    int open(boolean foreground) {
        if (!foreground || requested || closing) return -1;
        requested = true;
        return ++generation;
    }
    void stop() {
        if (!requested && !closing) return;
        requested = false;
        closing = true;
        ++generation;
    }
    void closed() { closing = false; }
    boolean canBegin(boolean preview, boolean mic) {
        return !closing && (requested ? preview : mic && !preview);
    }
    boolean accepts(int g) { return requested && g == generation; }
    boolean wanted() { return requested; }
    boolean closing() { return closing; }
}
