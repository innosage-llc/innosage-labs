package co.innosage.labs.airecorder.mcpdemo;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final int PICK = 9;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService local = Executors.newSingleThreadExecutor();
    private LinearLayout list;
    private TextView state, timer, trace;
    private Button load, share, stop;
    private Movie movie;
    private String srt;
    private Tunnel.Profile profile;
    private Tunnel tunnel;
    private long deadline;
    private long generation;
    private boolean visible;
    private final BroadcastReceiver screenOff = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent event) {
            if (Intent.ACTION_SCREEN_OFF.equals(event.getAction())) end("Screen off · profile cleared");
        }
    };

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private TextView line(String text, int size, boolean bold) {
        TextView field = new TextView(this);
        field.setText(text);
        field.setTextSize(size);
        field.setTextColor(0xff193144);
        if (bold) field.setTypeface(Typeface.DEFAULT_BOLD);
        field.setPadding(0, dp(6), 0, dp(6));
        list.addView(field);
        return field;
    }

    private Button button(String label, View.OnClickListener action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setOnClickListener(action);
        b.setEnabled(false);
        list.addView(b);
        return b;
    }

    @Override public void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        ScrollView scroll = new ScrollView(this);
        scroll.setFitsSystemWindows(true);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(20), dp(22), dp(20), dp(40));
        scroll.addView(list);
        setContentView(scroll);
        line("AI Recorder · MCP demo", 24, true);
        line("Synthetic interview  /  00:09  /  Android debug", 14, true);
        state = line("Checking video locally…", 17, true);
        state.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        timer = line("", 16, true);
        stop = button("Stop sharing", v -> end("Stopped · profile cleared"));
        stop.setVisibility(View.GONE);
        load = button("1. Load local demo profile", v -> openProfile());
        share = button("2. Share with AI · 5 min", v -> begin());
        line("Only four subtitles and up to three frames can go to OpenAI through the dedicated private tunnel. "
            + "No audio, video file or Library access. Stop blocks future reads, not delivered data.", 15, false);
        line("Keep this pane visible next to ChatGPT. Closing it or locking your phone ends the share.", 15, false);
        trace = line("", 14, false);
        movie = new Movie(getAssets());
        local.execute(() -> {
            try {
                String input = movie.cues();
                new Evidence(input, movie);
                Bitmap[] images = movie.check();
                ui.post(() -> {
                    if (isDestroyed()) return;
                    srt = input;
                    state.setText("Local check passed · not sharing");
                    load.setEnabled(true);
                    line("Check the answer here", 19, true);
                    line("Cue 2  /  “I clicked this and then got that error.”", 16, false);
                    for (int i = 0; i < images.length; i++) {
                        int t = Evidence.VISUAL_MS[i];
                        line(t + " ms", 14, true);
                        ImageView image = new ImageView(this);
                        image.setAdjustViewBounds(true);
                        image.setImageBitmap(images[i]);
                        image.setContentDescription("Synthetic frame at " + t + " milliseconds");
                        list.addView(image, -1, -2);
                    }
                    line("Cue 3  /  Camera paused. No image may be sent.", 15, true);
                });
            } catch (Exception ignored) {
                ui.post(() -> state.setText("Local fixture check failed · sharing disabled"));
            }
        });
    }

    private void openProfile() {
        end("Select a dedicated test profile, not a personal API key.");
        Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/json").putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        try { startActivityForResult(pick, PICK); }
        catch (RuntimeException ignored) { state.setText("No local file picker available."); }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK || result != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        if (!"content".equals(uri.getScheme()) || srt == null || tunnel != null) return;
        long n = ++generation;
        local.execute(() -> {
            try {
                Tunnel.Profile selected = new Tunnel.Profile(Tunnel.read(getContentResolver().openInputStream(uri), 2048));
                ui.post(() -> {
                    if (n != generation || !visible || isDestroyed()) return;
                    profile = selected;
                    state.setText("Test profile ready · offline");
                    share.setEnabled(true);
                });
            } catch (Exception ignored) {
                ui.post(() -> { if (n == generation) state.setText("Cannot use that profile. Check the demo JSON."); });
            }
        });
    }

    private void begin() {
        if (srt == null || !visible || profile == null || tunnel != null) return;
        long n = ++generation;
        try {
            tunnel = new Tunnel(profile, new Evidence(srt, movie), SystemClock::elapsedRealtimeNanos,
                (message, finished) -> ui.post(() -> {
                    if (generation != n || !visible) return;
                    if (finished) { end(message); return; }
                    state.setText(message);
                    if (trace.length() < 800) trace.append(message + "\n");
                }));
            profile = null;
            load.setVisibility(View.GONE);
            share.setVisibility(View.GONE);
            stop.setEnabled(true);
            stop.setVisibility(View.VISIBLE);
            trace.setText("");
            state.setText("Connecting to OpenAI…");
            deadline = SystemClock.elapsedRealtime() + Tunnel.DURATION_MS;
            tick.run();
            new Thread(tunnel, "recorder-private-demo").start();
        } catch (Exception ignored) { end("Could not start · profile cleared"); }
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (tunnel == null || !visible) return;
            long left = (deadline - SystemClock.elapsedRealtime() + 999) / 1000;
            if (left <= 0) { end("Expired · profile cleared"); return; }
            timer.setText(String.format(Locale.ROOT, "Share open · %d:%02d left", left / 60, left % 60));
            ui.postDelayed(this, 500);
        }
    };

    private void end(String message) {
        generation++;
        ui.removeCallbacks(tick);
        if (tunnel != null) tunnel.stop();
        tunnel = null;
        profile = null;
        timer.setText("");
        state.setText(message);
        stop.setEnabled(false);
        stop.setVisibility(View.GONE);
        load.setVisibility(View.VISIBLE);
        share.setVisibility(View.VISIBLE);
        share.setEnabled(false);
    }

    @Override protected void onStart() {
        super.onStart();
        visible = true;
        // A system-only broadcast; a visible, unfocused split-screen pane is allowed to keep sharing.
        registerReceiver(screenOff, new IntentFilter(Intent.ACTION_SCREEN_OFF));
    }

    @Override protected void onStop() {
        visible = false;
        unregisterReceiver(screenOff);
        end("Not sharing · profile cleared");
        super.onStop();
    }

    @Override protected void onDestroy() { local.shutdownNow(); super.onDestroy(); }
}
