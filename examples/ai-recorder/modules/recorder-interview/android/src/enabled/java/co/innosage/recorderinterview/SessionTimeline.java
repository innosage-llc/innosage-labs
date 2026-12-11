package co.innosage.recorderinterview;

import java.io.File;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

final class SessionTimeline {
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
