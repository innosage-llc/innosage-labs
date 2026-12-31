package co.innosage.labs.airecorder.mcpdemo;

import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.media.MediaExtractor;
import android.media.MediaMetadataRetriever;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.IOException;

/** Decoder for this generated intra-only, fixed 10 fps fixture. Never accepts arbitrary media. */
final class Movie implements Evidence.FrameReader {
    private final AssetManager assets;
    Movie(AssetManager assets) { this.assets = assets; }

    String cues() throws IOException { return Tunnel.read(assets.open("demo.srt"), 2048); }

    private Bitmap frame(int ms) throws IOException {
        if (ms < 0 || ms >= 9000 || ms % 100 != 0) throw new IOException();
        int index = ms / 100;
        try (AssetFileDescriptor fd = assets.openFd("demo.mp4")) {
            MediaExtractor track = new MediaExtractor();
            try {
                track.setDataSource(fd.getFileDescriptor(), fd.getStartOffset(), fd.getLength());
                if (track.getTrackCount() != 1) throw new IOException();
                track.selectTrack(0);
                for (int i = 0; i <= index; i++) {
                    if (track.getSampleTime() != i * 100000L
                            || (track.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0) throw new IOException();
                    if (i < index && !track.advance()) throw new IOException();
                }
            } finally { track.release(); }
            MediaMetadataRetriever decoder = new MediaMetadataRetriever();
            try {
                decoder.setDataSource(fd.getFileDescriptor(), fd.getStartOffset(), fd.getLength());
                Bitmap image = decoder.getFrameAtIndex(index);
                if (image == null || image.getWidth() != 640 || image.getHeight() != 400) throw new IOException();
                return image;
            } finally { decoder.release(); }
        }
    }

    // Locally check the actual decoder and pause guard without starting a network session.
    Bitmap[] check() throws IOException {
        Bitmap[] preview = new Bitmap[3];
        for (int i = 0; i < preview.length; i++) preview[i] = frame(Evidence.VISUAL_MS[i]);
        Bitmap paused = frame(5500);
        try {
            for (int y = 0; y < paused.getHeight(); y += 20) {
                for (int x = 0; x < paused.getWidth(); x += 20) {
                    if ((paused.getPixel(x, y) & 0xf0f0f0) != 0) throw new IOException();
                }
            }
            // Tapped scene has exactly one green button. No text/OCR path can disclose its label or code.
            if (green(preview[1], 46) == green(preview[1], 340)) throw new IOException();
            if (green(preview[0], 46) || green(preview[0], 340)) throw new IOException();
            boolean toast = false;
            for (int y = 305; y < 362; y += 2) {
                for (int x = 36; x < 430; x += 2) {
                    int p = preview[2].getPixel(x, y);
                    if (((p >>> 16) & 255) > 115 && ((p >>> 8) & 255) < 90) toast = true;
                }
            }
            if (!toast) throw new IOException();
            return preview;
        } finally { paused.recycle(); }
    }

    private static boolean green(Bitmap bitmap, int x) {
        int p = bitmap.getPixel(x, 144);
        return ((p >>> 16) & 255) < 40 && ((p >>> 8) & 255) > 75;
    }

    @Override public String jpegAt(int ms) throws IOException {
        if (ms != 1500 && ms != 2500 && ms != 3500) throw new IOException();
        Bitmap image = frame(ms);
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            if (!image.compress(Bitmap.CompressFormat.JPEG, 92, output)) throw new IOException();
            return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } finally { image.recycle(); }
    }
}
