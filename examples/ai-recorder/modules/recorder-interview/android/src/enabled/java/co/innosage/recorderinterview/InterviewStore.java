package co.innosage.recorderinterview;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;

/** Private finalized MP4 index and recoverable, opt-in retry sources. No disk mutation on read. */
final class InterviewStore {
    private static final Pattern SAVED = Pattern.compile("interview-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}\\.(?:mp4|mov)");
    private static final Pattern WORK = Pattern.compile("draft-[a-f0-9]{32}");
    private static final Pattern CLIP = Pattern.compile("part-[0-9]{3}\\.mp4");
    private static final String READY = "ready.bin", STAGING = "ready.pending", SPEECH = "speech.wav";
    private static final int MAGIC = 0x52434431; // RCD1
    // Explicitly armed microphone-only take. Never reinterpret empty RCD1 journals as intentional.
    private static final int BLACK_ONLY = 0x52434232; // RCB2: accepted live PCM precedes final cut.
    private static final int MAX_CLIPS = 999;
    // Keep valid legacy manifests readable, including their original timeline.
    private static final long MAX_DURATION_MS = SessionTimeline.CAPTURE_LIMIT_MS, MAX_MANIFEST_BYTES = 64 * 1024;
    private final File exports, drafts;

    InterviewStore(File filesDir) {
        // Android may alias /data/user/0 (system-owned) to the real app data directory.
        File trustedRoot;
        try { trustedRoot = filesDir.getCanonicalFile(); }
        catch (IOException failure) { trustedRoot = filesDir.getAbsoluteFile(); }
        exports = new File(trustedRoot, "recorder-interviews");
        drafts = new File(trustedRoot, "recorder-interview-drafts");
    }

    void prepare() throws IOException {
        createRoot(exports);
        createRoot(drafts);
    }

    File[] savedFiles() {
        if (!realDirectory(exports)) return new File[0];
        File[] files = exports.listFiles(f -> findSaved(f.getName()) != null);
        return recent(files);
    }

    File findSaved(String id) {
        if (!matches(SAVED, id) || !realDirectory(exports)) return null;
        File file = new File(exports, id);
        return readableSource(file) ? file : null;
    }

    boolean removeSaved(String id) {
        try {
            File file = findSaved(id);
            return file != null && file.delete();
        } catch (SecurityException denied) {
            return false;
        }
    }

    File outputFor(String id) throws IOException {
        require(matches(SAVED, id) && realDirectory(exports), "Invalid interview output");
        File file = new File(exports, id);
        require(canonical(file) && (!Files.exists(file.toPath(), LinkOption.NOFOLLOW_LINKS) || regular(file)),
                "Unsafe interview output");
        return file;
    }

    // A continuation ID is reserved before the preview opens, sometimes on a
    // different day. Stamp the actual Record action, also for a later retry.
    void startContinuation(String id) throws IOException {
        File joins = new File(exports.getParentFile(), "recorder-joins");
        require(matches(SAVED, id) && realDirectory(joins) && regular(new File(joins, id + ".intent")),
                "Missing continuation");
        File start = new File(joins, id + ".started");
        require(start.createNewFile(), "Continuation already started");
    }

    File newDraftDirectory() throws IOException {
        prepare();
        File file = new File(drafts, "draft-" + UUID.randomUUID().toString().replace("-", ""));
        require(file.mkdir() && ownsDraft(file), "Could not create interview draft");
        return file;
    }

    void writeReady(File directory, File audio, long durationMillis, List<SessionTimeline.Segment> clips,
            String id, boolean portrait) throws IOException {
        writeReady(directory, audio, durationMillis, clips, id, portrait, false);
    }

    void writeReady(File directory, File audio, long durationMillis, List<SessionTimeline.Segment> clips,
            String id, boolean portrait, boolean blackOnlyAllowed) throws IOException {
        validate(directory, audio, durationMillis, clips, id, blackOnlyAllowed);
        File pending = new File(directory, STAGING), ready = new File(directory, READY);
        if (Files.exists(pending.toPath(), LinkOption.NOFOLLOW_LINKS)) {
            require(regular(pending) && pending.delete(), "Unsafe interview manifest staging");
        }
        require(!Files.exists(ready.toPath(), LinkOption.NOFOLLOW_LINKS) || regular(ready),
                "Unsafe interview manifest");
        require(pending.createNewFile(), "Could not stage interview manifest");
        try {
            try (FileOutputStream raw = new FileOutputStream(pending);
                 DataOutputStream out = new DataOutputStream(raw)) {
                out.writeInt(clips.isEmpty() ? BLACK_ONLY : MAGIC);
                out.writeUTF(id);
                out.writeLong(durationMillis);
                out.writeBoolean(portrait);
                out.writeInt(clips.size());
                for (SessionTimeline.Segment clip : clips) {
                    out.writeUTF(clip.file.getName());
                    out.writeLong(clip.startMs);
                    out.writeLong(clip.endMs);
                }
                out.flush();
                raw.getFD().sync();
            }
            Files.move(pending.toPath(), ready.toPath(), StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
        } finally {
            if (regular(pending)) pending.delete();
        }
    }

    Draft recover() {
        if (!realDirectory(drafts)) return null;
        File[] directories = drafts.listFiles(this::ownsDraft);
        if (directories == null) return null;
        Draft newest = null;
        long newestTime = Long.MIN_VALUE;
        for (File directory : directories) {
            try {
                Draft draft = readReady(directory);
                long timestamp = new File(directory, READY).lastModified();
                if (newest == null || timestamp > newestTime || (timestamp == newestTime &&
                        directory.getName().compareTo(newest.directory.getName()) > 0)) {
                    newest = draft;
                    newestTime = timestamp;
                }
            } catch (IOException | SecurityException ignored) { /* A corrupt draft never masks a valid draft. */ }
        }
        return newest;
    }

    private Draft readReady(File directory) throws IOException {
        File ready = new File(directory, READY);
        require(readableSource(ready) && ready.length() <= MAX_MANIFEST_BYTES, "Invalid or missing journal");
        try (var in = new DataInputStream(new FileInputStream(ready))) {
            int marker = in.readInt();
            require(marker == MAGIC || marker == BLACK_ONLY, "Unknown interview manifest");
            String id = in.readUTF();
            long duration = in.readLong();
            boolean portrait = in.readBoolean();
            int size = in.readInt();
            require(marker == BLACK_ONLY ? size == 0 : size > 0 && size <= MAX_CLIPS, "Invalid interview clip count");
            var clips = new ArrayList<SessionTimeline.Segment>(size);
            for (int i = 0; i < size; i++) {
                String name = in.readUTF();
                require(matches(CLIP, name), "Invalid interview clip name");
                clips.add(new SessionTimeline.Segment(new File(directory, name), in.readLong(), in.readLong()));
            }
            require(in.read() == -1, "Unexpected trailing interview manifest data");
            File audio = new File(directory, SPEECH);
            validate(directory, audio, duration, clips, id, marker == BLACK_ONLY);
            return new Draft(directory, audio, duration, clips, id, portrait);
        }
    }

    // No marker can be relied upon when storage is full. An unjournaled
    // directory may contain the only originals, even if WAV finalization
    // failed. Startup and navigation never delete such sources.
    boolean canRetry(File directory, File audio, long duration, List<SessionTimeline.Segment> clips, String id) {
        return canRetry(directory, audio, duration, clips, id, false);
    }

    boolean canRetry(File directory, File audio, long duration, List<SessionTimeline.Segment> clips, String id,
            boolean blackOnlyAllowed) {
        try {
            validate(directory, audio, duration, clips, id, blackOnlyAllowed);
            return true;
        } catch (IOException | SecurityException incomplete) {
            return false;
        }
    }

    void clearCommittedDraft(File directory, String id) {
        if (!ownsDraft(directory) || findSaved(id) == null) return;
        // CameraX may leave a nonempty file even on failure. A verified
        // movie does not prove that an unjournaled part was included in it.
        var included = new HashSet<File>();
        try {
            Draft draft = readReady(directory);
            if (!id.equals(draft.id)) return;
            for (var clip : draft.clips) included.add(clip.file);
        } catch (IOException | SecurityException unreadable) {
            return;
        }
        File[] entries = directory.listFiles();
        if (entries == null) return;
        for (File file : entries) {
            String name = file.getName();
            if (regular(file) && (included.contains(file) || name.equals(SPEECH) || name.equals(READY) ||
                    name.equals(STAGING) || name.equals("composing.mp4") || name.equals("blackout-verified.mp4") ||
                    name.equals("synthetic-black.png"))) file.delete();
        }
        directory.delete(); // Fails harmlessly if an unrelated item remains.
    }

    private void validate(File directory, File audio, long duration, List<SessionTimeline.Segment> clips,
            String id, boolean blackOnlyAllowed) throws IOException {
        require(ownsDraft(directory) && matches(SAVED, id) && id.endsWith(".mp4"), "Invalid interview draft or identity");
        require(ownedSource(directory, audio, SPEECH), "Invalid interview audio");
        require(duration > 0 && duration <= MAX_DURATION_MS && clips != null && (blackOnlyAllowed || !clips.isEmpty())
                        && clips.size() <= MAX_CLIPS,
                "Invalid interview timeline");
        // MicrophoneTrack writes this exact mono PCM header only after all
        // samples (including intentional silence) have reached the private WAV.
        long bytes = duration * SessionTimeline.AUDIO_RATE / 1000 * 2;
        require(audio.length() == bytes + 44, "Incomplete interview audio");
        try (var in = new DataInputStream(new FileInputStream(audio))) {
            require(in.readInt() == 0x52494646 && Integer.reverseBytes(in.readInt()) == bytes + 36
                    && in.readInt() == 0x57415645 && in.readInt() == 0x666d7420
                    && Integer.reverseBytes(in.readInt()) == 16 && Integer.reverseBytes(in.readInt()) == 0x00010001
                    && Integer.reverseBytes(in.readInt()) == SessionTimeline.AUDIO_RATE
                    && Integer.reverseBytes(in.readInt()) == SessionTimeline.AUDIO_RATE * 2
                    && Integer.reverseBytes(in.readInt()) == 0x00100002
                    && in.readInt() == 0x64617461 && Integer.reverseBytes(in.readInt()) == bytes,
                    "Unfinished interview audio");
        }
        var seen = new HashSet<String>();
        for (SessionTimeline.Segment clip : clips) {
            require(clip != null && clip.file != null && matches(CLIP, clip.file.getName()) &&
                    ownedSource(directory, clip.file, clip.file.getName()) && seen.add(clip.file.getName()) &&
                    clip.startMs >= 0 && clip.startMs < clip.endMs && clip.endMs <= duration,
                    "Invalid interview clip");
        }
    }

    private boolean ownsDraft(File file) {
        return file != null && matches(WORK, file.getName()) && drafts.equals(file.getParentFile()) &&
                realDirectory(drafts) && realDirectory(file);
    }

    private static boolean ownedSource(File directory, File file, String name) {
        return file != null && new File(directory, name).equals(file) && readableSource(file);
    }

    private static File[] recent(File[] files) {
        if (files == null) return new File[0];
        Arrays.sort(files, Comparator.comparingLong(File::lastModified).reversed().thenComparing(File::getName));
        return files;
    }

    private static void createRoot(File dir) throws IOException {
        require(canonical(dir) && (realDirectory(dir) || dir.mkdir()) && realDirectory(dir),
                "Could not open private interview storage");
    }

    private static boolean realDirectory(File file) {
        return canonical(file) && Files.isDirectory(file.toPath(), LinkOption.NOFOLLOW_LINKS);
    }

    private static boolean regular(File file) {
        return canonical(file) && Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS);
    }

    private static boolean readableSource(File file) { return regular(file) && file.length() > 0; }

    private static boolean canonical(File file) {
        try { return file.getCanonicalFile().equals(file.getAbsoluteFile()); }
        catch (IOException | SecurityException failure) { return false; }
    }

    private static boolean matches(Pattern pattern, String value) {
        return value != null && pattern.matcher(value).matches();
    }

    private static void require(boolean condition, String error) throws IOException {
        if (!condition) throw new IOException(error);
    }

    static final class Draft {
        final File directory, audio;
        final long durationMillis;
        final List<SessionTimeline.Segment> clips;
        final String id;
        final boolean portrait;

        Draft(File directory, File audio, long durationMillis, List<SessionTimeline.Segment> clips,
                String id, boolean portrait) {
            this.directory = directory;
            this.audio = audio;
            this.durationMillis = durationMillis;
            this.clips = java.util.Collections.unmodifiableList(new ArrayList<>(clips));
            this.id = id;
            this.portrait = portrait;
        }
    }
}
