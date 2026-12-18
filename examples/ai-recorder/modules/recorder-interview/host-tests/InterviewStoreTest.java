package co.innosage.recorderinterview;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;

public final class InterviewStoreTest {
    private static final String FIRST = "interview-20261211-150000-aaaa0001.mp4";
    private static final String SECOND = "interview-20261211-150001-aaaa0002.mp4";

    public static void main(String[] args) throws Exception {
        Path temp = Files.createTempDirectory("interview-store-test").toRealPath();
        try {
            File files = Files.createDirectory(temp.resolve("files")).toFile();
            Path alias = Files.createSymbolicLink(temp.resolve("trusted-app-files"), files.toPath());
            var store = new InterviewStore(alias.toFile());
            store.prepare();
            check(store.recover() == null && store.savedFiles().length == 0, "empty store");
            String movie = "interview-20261211-150000-f0000001.mov";
            File imported = put(store.outputFor(movie));
            check(store.savedFiles().length == 1 && imported.equals(store.findSaved(movie)), "restore imported MOV");
            check(store.findSaved("../" + movie) == null && store.findSaved("picker.mov") == null, "reject external paths");
            check(store.removeSaved(movie) && store.savedFiles().length == 0, "remove imported MOV");
            File first = put(store.outputFor(FIRST));
            File second = put(store.outputFor(SECOND));
            check(first.setLastModified(1000) && second.setLastModified(2000), "saved ordering fixture");
            File empty = Files.createFile(store.outputFor("interview-20261211-150001-aaaa0003.mp4").toPath()).toFile();
            File partial = put(new File(first.getParentFile(), "composing.mp4"));
            File outside = put(temp.resolve("outside.mp4").toFile());
            var linked = new File(first.getParentFile(), "interview-20261211-150001-aaaa0004.mp4");
            Files.createSymbolicLink(linked.toPath(), outside.toPath());
            var restarted = new InterviewStore(files);
            check(List.of(restarted.savedFiles()).equals(List.of(second, first)), "cold list, no pending/empty/symlink");
            check(restarted.findSaved("../" + FIRST) == null && restarted.findSaved(linked.getName()) == null,
                    "unsafe saved paths rejected");
            rejects(() -> restarted.outputFor(linked.getName()));

            var draft = store.newDraftDirectory();
            var audio = wave(new File(draft, "speech.wav"), 3000);
            var clip = put(new File(draft, "part-001.mp4"));
            var clips = List.of(new SessionTimeline.Segment(clip, 200, 2100));
            check(restarted.recover() == null, "abandoned or partial draft is not ready");
            rejects(() -> store.writeReady(draft, audio, 305001, clips, FIRST, true));
            rejects(() -> store.writeReady(draft, audio, 3000, List.of(clips.get(0), clips.get(0)), FIRST, true));
            rejects(() -> store.writeReady(draft, outside, 3000, clips, FIRST, true));
            rejects(() -> store.writeReady(draft, audio, 2000, clips, FIRST, true));
            store.writeReady(draft, audio, 3000, clips, FIRST, true);
            wave(audio, 3100);
            store.writeReady(draft, audio, 3100, clips, FIRST, true);
            var ready = restarted.recover();
            check(ready != null && ready.id.equals(FIRST) && ready.audio.equals(audio) &&
                    ready.directory.equals(draft) && ready.durationMillis == 3100 && ready.portrait &&
                    ready.clips.size() == 1 && ready.clips.get(0).endMs == 2100, "readback of all fields");

            var newer = store.newDraftDirectory();
            var newerAudio = wave(new File(newer, "speech.wav"), 3000);
            rejects(() -> store.writeReady(newer, newerAudio, 3000, List.of(), SECOND, false));
            check(!store.canRetry(newer, newerAudio, 3000, List.of(), SECOND), "zero-clip journal cannot be retried");
            // Start on black, receive PCM, fail the first bind before a writer
            // exists, and stop. A late callback cannot reopen the camera.
            var gate = new CameraGate();
            var pcm = new SessionTimeline.MicEvidence();
            check(gate.canBegin(false, true), "mic-only take can start");
            boolean startedBlack = !gate.wanted();
            check(!store.canRetry(newer, newerAudio, 3000, List.of(), SECOND, startedBlack && pcm.included(3000)),
                    "an armed microphone with only synthetic silence cannot recover");
            pcm.accept(2400, 960);
            int opening = gate.open(true);
            check(opening >= 0, "attempt to resume the camera");
            gate.stop();
            gate.closed();
            check(!gate.accepts(opening), "failed bind stays closed");
            store.writeReady(newer, newerAudio, 3000, List.of(), SECOND, false, startedBlack && pcm.included(3000));
            check(new File(draft, "ready.bin").setLastModified(1000), "older journal");
            var black = new InterviewStore(files).recover();
            check(black != null && black.id.equals(SECOND) && black.clips.isEmpty()
                    && store.canRetry(newer, newerAudio, 3000, List.of(), SECOND, true), "recover camera-off take");
            var plan = SessionTimeline.plan(black.durationMillis, black.clips);
            check(plan.size() == 1 && plan.get(0).black() && plan.get(0).durationMs() == 3000,
                    "no camera means full-length black, not an empty video");
            rejects(() -> store.writeReady(newer, newerAudio, 3001, List.of(), SECOND, false, true));
            var newerClip = put(new File(newer, "part-001.mp4"));
            store.writeReady(newer, newerAudio, 3000,
                    List.of(new SessionTimeline.Segment(newerClip, 20, 1900)), SECOND, false);
            File olderCommit = new File(draft, "ready.bin");
            File newerCommit = new File(newer, "ready.bin");
            check(olderCommit.setLastModified(1000) && newerCommit.setLastModified(2000), "draft times fixture");
            check(restarted.recover().id.equals(SECOND), "most recent valid draft wins");
            // Exact historical RCD1 layout with no clips and valid WAV, plus
            // an unindexed private part whose cut cannot be reconstructed.
            try (var out = new java.io.DataOutputStream(Files.newOutputStream(newerCommit.toPath()))) {
                out.writeInt(0x52434431);
                out.writeUTF(SECOND);
                out.writeLong(3000);
                out.writeBoolean(false);
                out.writeInt(0);
            }
            var legacyBytes = Files.readAllBytes(newerCommit.toPath());
            var cold = new InterviewStore(files);
            check(cold.recover().id.equals(FIRST), "skip legacy zero-clip draft without hiding valid footage");
            cold.clearCommittedDraft(newer, SECOND);
            check(newerAudio.isFile() && newerClip.isFile()
                    && java.util.Arrays.equals(legacyBytes, Files.readAllBytes(newerCommit.toPath())),
                    "retain incomplete legacy sources and exact journal even when the ID has a saved file");
            Files.writeString(newerCommit.toPath(), "malformed");
            check(restarted.recover().id.equals(FIRST), "skip malformed ready without deleting");
            check(newerCommit.exists() && first.exists(), "no auto deletion on read after promotion");

            File interrupted = store.newDraftDirectory();
            put(new File(interrupted, "speech.wav"));
            var unrelated = put(new File(interrupted, "unrelated.txt"));
            check(new File(interrupted, "speech.wav").exists() && unrelated.exists()
                    && new InterviewStore(files).recover().id.equals(FIRST), "never delete sources without timing");

            File unknown = put(new File(draft, "do-not-delete"));
            var sourceLink = new File(draft, "part-002.mp4");
            Files.createSymbolicLink(sourceLink.toPath(), outside.toPath());
            rejects(() -> store.writeReady(draft, audio, 3100,
                    List.of(new SessionTimeline.Segment(sourceLink, 0, 100)), FIRST, true));
            var synthetic = put(new File(draft, "synthetic-black.png"));
            var failedPart = put(new File(draft, "part-003.mp4"));
            store.clearCommittedDraft(files, FIRST);
            store.clearCommittedDraft(draft, SECOND);
            check(audio.isFile() && clip.isFile(), "a different committed ID cannot release this draft");
            store.clearCommittedDraft(draft, FIRST);
            check(!audio.exists() && !clip.exists() && !synthetic.exists() && !olderCommit.exists(), "known cleanup");
            check(failedPart.exists(), "never sweep an unjournaled camera output even after successful export");
            check(first.exists() && second.exists() && unknown.exists() && outside.exists() &&
                    Files.isSymbolicLink(sourceLink.toPath()) && newer.exists(), "unrelated and symlink preserved");

            File unsafeFiles = Files.createDirectory(temp.resolve("unsafe-files")).toFile();
            Files.createSymbolicLink(new File(unsafeFiles, "recorder-interviews").toPath(), first.getParentFile().toPath());
            var unsafeStore = new InterviewStore(unsafeFiles);
            rejects(unsafeStore::prepare);
            check(unsafeStore.savedFiles().length == 0, "reject symlink storage root");
            check(!unsafeStore.removeSaved(FIRST) && !restarted.removeSaved("../" + FIRST)
                    && !restarted.removeSaved(linked.getName()) && !restarted.removeSaved(partial.getName())
                    && !restarted.removeSaved(empty.getName()), "reject unverified deletion targets");
            check(restarted.removeSaved(FIRST) && !first.exists() && !restarted.removeSaved(FIRST),
                    "only an existing saved clip can be removed");
            check(List.of(store.savedFiles()).equals(List.of(second)) && partial.exists() && empty.exists()
                    && outside.exists() && Files.isSymbolicLink(linked.toPath()) && newerCommit.exists(),
                    "deletion preserves other videos, partials, symlinks and drafts");
            delayedWake(Files.createDirectory(temp.resolve("delayed-wake")).toFile());
            replacedActivity(Files.createDirectory(temp.resolve("replaced-activity")).toFile());
            storageFailure(Files.createDirectory(temp.resolve("storage-failure")).toFile());
            System.out.println("InterviewStoreTest passed");
        } finally {
            try (var tree = Files.walk(temp)) {
                for (Path p : tree.sorted(Comparator.reverseOrder()).toList()) Files.delete(p);
            }
        }
    }

    private static void delayedWake(File files) throws Exception {
        var store = new InterviewStore(files);
        File dir = store.newDraftDirectory();
        int limit = Math.toIntExact(SessionTimeline.CAPTURE_LIMIT_MS);
        File audio = wave(new File(dir, "speech.wav"), limit);
        File clip = put(new File(dir, "part-001.mp4"));
        long wakeMs = limit + 606_000L;
        long cutoff = SessionTimeline.captureMillis(wakeMs);
        check(cutoff == limit && SessionTimeline.captureMillis(limit - 1) == limit - 1
                && SessionTimeline.captureMillis(limit) == cutoff && SessionTimeline.captureMillis(-1) == 0,
                "late timer and normal stop use the same bounded clock");
        check(SessionTimeline.captureSamples(wakeMs) == limit * 48L && SessionTimeline.captureSamples(500) == 24_000,
                "WAV timeline and silence cannot grow past the bounded horizon");
        var interrupted = SessionTimeline.capturedClip(clip, 20, wakeMs, (limit - 1250));
        check(interrupted.endMs == (limit - 1250), "camera cut before sleep wins");
        var late = SessionTimeline.capturedClip(clip, 20, wakeMs, Long.MAX_VALUE);
        check(late.endMs == cutoff && SessionTimeline.capturedClip(clip, cutoff, 10, wakeMs) == null,
                "an uncut finalization cannot cross the deadline or open a late interval");
        // Original bug: elapsed realtime > 305 seconds was passed directly to writeReady.
        rejects(() -> store.writeReady(dir, audio, wakeMs, List.of(interrupted), FIRST, true));
        for (int attempt = 0; attempt < 2; attempt++) {
            store.writeReady(dir, audio, cutoff, List.of(interrupted), FIRST, true);
            var reopened = new InterviewStore(files);
            var ready = reopened.recover();
            check(ready != null && ready.durationMillis == cutoff && ready.id.equals(FIRST)
                    && ready.audio.equals(audio) && ready.clips.get(0).file.equals(clip)
                    && reopened.savedFiles().length == 0, "retry and cold reopen keep original sources private");
            var plan = SessionTimeline.plan(ready.durationMillis, ready.clips);
            check(plan.size() == 3 && plan.get(2).black() && plan.get(2).startMs == (limit - 1250)
                    && plan.get(2).endMs == cutoff, "only the remaining 1250 ms are black after sleep");
        }
        wave(audio, 304_000);
        store.writeReady(dir, audio, 304_000, List.of(new SessionTimeline.Segment(clip, 20, 300_000)), FIRST, true);
        check(new InterviewStore(files).recover().durationMillis == 304_000, "do not truncate old ready drafts");

        File prior = store.newDraftDirectory();
        File priorClip = put(new File(prior, "part-001.mp4"));
        File priorWave = new File(prior, "speech.wav");
        try (var out = new java.io.RandomAccessFile(priorWave, "rw")) {
            int bytes = 306_000 * 96;
            out.writeBytes("RIFF");
            out.writeInt(Integer.reverseBytes(bytes + 36));
            out.writeBytes("WAVE");
            out.setLength(bytes + 44L);
        }
        check(priorClip.isFile() && priorWave.isFile() && store.recover().directory.equals(dir),
                "keep pre-fix overrun sources, never invent missing privacy boundaries");
    }

    private static void replacedActivity(File files) throws Exception {
        var store = new InterviewStore(files);
        File dir = store.newDraftDirectory();
        File audio = wave(new File(dir, "speech.wav"), 7400);
        File clip = put(new File(dir, "part-001.mp4"));
        var pending = new StopHandoff(FIRST, 7400);
        StopHandoff.Receiver destroyed = result -> { throw new AssertionError("stale Activity received a save"); };
        pending.attach(destroyed);
        pending.detach(destroyed);
        var replacement = new InterviewStore(files);
        check(replacement.recover() == null && audio.isFile() && clip.isFile(),
                "before finalization: keep stopped sources, but never present a guessed timeline");

        var results = new java.util.ArrayList<StopHandoff>();
        StopHandoff.Receiver next = results::add;
        pending.attach(next);
        check(results.isEmpty(), "replacement waits through both callbacks");
        var clips = List.of(new SessionTimeline.Segment(clip, 50, 4300));
        store.writeReady(dir, audio, 7400, clips, FIRST, true);
        var draft = new InterviewStore.Draft(dir, audio, 7400, clips, FIRST, true);
        pending.complete(draft, true, false, "Retry save");
        pending.complete(draft, true, false, "Repeat");
        pending.attach(next);
        check(results.size() == 1 && results.get(0).draft == draft && !pending.published
                && pending.journaled && pending.note.equals("Retry save"), "exactly one retry for the old take");
        var cold = new InterviewStore(files);
        var recovered = cold.recover();
        check(recovered.id.equals(FIRST) && recovered.durationMillis == 7400 && recovered.audio.equals(audio)
                && recovered.clips.size() == 1 && recovered.clips.get(0).endMs == 4300
                && cold.savedFiles().length == 0, "cold reopen preserves the privacy cut and original ID");

        var exporting = new StopHandoff(FIRST, 7400);
        put(store.outputFor(FIRST));
        store.clearCommittedDraft(dir, FIRST);
        exporting.complete(null, true, true, "Saved");
        exporting.attach(next);
        check(results.size() == 2 && results.get(1).published && results.get(1).draft == null
                && !dir.exists() && cold.recover() == null && cold.savedFiles().length == 1,
                "already-committed MP4 before reattachment stays single and needs no retry");

        StopHandoff.publish(FIRST, 7400);
        check(StopHandoff.unclaimed().id.equals(FIRST) && !StopHandoff.claim(SECOND)
                && StopHandoff.unclaimed().durationMs == 7400, "snapshot and stale ID do not consume a commit");
        check(StopHandoff.hasCommit(FIRST) && !StopHandoff.hasCommit(SECOND) && StopHandoff.hasCommit(FIRST),
                "an unmounted render did not consume the Library destination");
        check(StopHandoff.claim(FIRST) && !StopHandoff.claim(FIRST) && StopHandoff.unclaimed() == null,
                "the remounted consumer can claim a commit exactly once");

        StopHandoff.reportFailure(SECOND, "Incomplete sources");
        check(StopHandoff.unclaimed() == null && !StopHandoff.claimFailure(FIRST)
                && StopHandoff.unclaimedFailure().id.equals(SECOND)
                && StopHandoff.unclaimedFailure().message.equals("Incomplete sources"),
                "a failed stop survives until a replacement sees the idle snapshot, never as a commit");
        check(StopHandoff.claimFailure(SECOND) && !StopHandoff.claimFailure(SECOND)
                && StopHandoff.unclaimedFailure() == null, "the exact terminal outcome is surfaced once");
    }

    private static void storageFailure(File files) throws Exception {
        var store = new InterviewStore(files);
        File dir = store.newDraftDirectory();
        File clip = put(new File(dir, "part-001.mp4"));
        var clips = List.of(new SessionTimeline.Segment(clip, 10, 1250));
        File audio = put(new File(dir, "speech.wav"));
        check(!store.canRetry(dir, null, 2000, clips, FIRST) && !store.canRetry(dir, audio, 2000, clips, FIRST),
                "no retry after an interrupted WAV write");
        try (var raw = new java.io.RandomAccessFile(audio, "rw")) { raw.setLength(44 + 2000 * 96); }
        check(!store.canRetry(dir, audio, 2000, clips, FIRST), "length alone cannot certify completion");
        store.clearCommittedDraft(dir, FIRST);
        check(new InterviewStore(files).recover() == null && audio.exists() && clip.exists(),
                "retain originals even if Stop cannot write a marker or finish the WAV");

        wave(audio, 2000);
        File busy = Files.createDirectory(dir.toPath().resolve("ready.pending")).toFile();
        rejects(() -> store.writeReady(dir, audio, 2000, clips, FIRST, true));
        check(store.canRetry(dir, audio, 2000, clips, FIRST) && !store.canRetry(dir, audio, 1999, clips, FIRST),
                "only the complete original timeline can retry while the process survives");
        var cold = new InterviewStore(files);
        cold.clearCommittedDraft(dir, FIRST);
        check(cold.recover() == null && cold.savedFiles().length == 0 && audio.isFile() && clip.isFile(),
                "cold open retains unjournaled sources and never guesses the cuts or creates a Library item");
        Files.delete(busy.toPath());
        store.writeReady(dir, audio, 2000, clips, FIRST, true);
        cold.clearCommittedDraft(dir, FIRST);
        check(cold.recover().id.equals(FIRST) && audio.isFile() && clip.isFile(),
                "even the complete journal needs a committed output before cleanup");
        Files.move(clip.toPath(), new File(dir, "unavailable").toPath());
        check(!store.canRetry(dir, audio, 2000, clips, FIRST) && cold.recover() == null && audio.isFile(),
                "unknown or absent camera chunks never become a black-only retry");
    }

    private static File wave(File file, int durationMs) throws IOException {
        try (var out = new java.io.RandomAccessFile(file, "rw")) {
            int bytes = durationMs * 96;
            out.setLength(44L + bytes);
            out.writeBytes("RIFF");
            out.writeInt(Integer.reverseBytes(bytes + 36));
            out.writeBytes("WAVEfmt ");
            for (int word : new int[] {16, 0x00010001, 48000, 96000, 0x00100002}) {
                out.writeInt(Integer.reverseBytes(word));
            }
            out.writeBytes("data");
            out.writeInt(Integer.reverseBytes(bytes));
        }
        return file;
    }

    private static File put(File file) throws IOException {
        Files.write(file.toPath(), new byte[] { 42 });
        return file;
    }
    private static void check(boolean value, String message) {
        if (!value) throw new AssertionError(message);
    }
    private interface Io { void run() throws IOException; }
    private static void rejects(Io operation) throws IOException {
        try { operation.run(); }
        catch (IOException expected) { return; }
        throw new AssertionError("Expected IOException");
    }
}
