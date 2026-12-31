package co.innosage.labs.airecorder.mcpdemo;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Minimal private-tunnel spike. No inbound listener, endpoint override, telemetry or external proxy. */
final class Tunnel implements Runnable {
    static final long DURATION_MS = 300_000;
    private static final String SHARD = "X-Tunnel-Shard-Token";
    private static final Pattern TIMEOUT = Pattern.compile("([0-9]+)(ns|us|ms|s|m|h)");
    private static final String BASE = "https://api.openai.com/v1/tunnels/";

    interface Clock { long nanos(); }
    interface Status { void show(String text, boolean finished); }
    static final class Profile {
        final String id;
        final String key;
        Profile(String json) throws JSONException {
            JSONObject input = new JSONObject(json);
            id = input.getString("tunnel_id");
            key = input.getString("runtime_key");
            if (input.length() != 2 || !id.matches("tunnel_(?:[a-z0-9]{4}_)?[a-z0-9]{32}")
                    || !key.matches("[A-Za-z0-9_.~-]{20,512}")) throw new JSONException("Invalid profile");
        }
    }

    private final Profile profile;
    private final Evidence evidence;
    private final Clock clock;
    private final Status status;
    private final long openedMs;
    private final long expires;
    private volatile boolean stopped;
    private volatile HttpsURLConnection active;
    private volatile Thread worker;
    private final ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor();
    private String pollHint;

    Tunnel(Profile profile, Evidence evidence, Clock clock, Status status) {
        this.profile = profile;
        this.evidence = evidence;
        this.clock = clock;
        this.status = status;
        openedMs = System.currentTimeMillis();
        expires = clock.nanos() + TimeUnit.MILLISECONDS.toNanos(DURATION_MS);
    }

    private boolean live(long deadline) {
        return !stopped && clock.nanos() < Math.min(deadline, expires);
    }

    void stop() {
        stopped = true;
        Thread thread = worker;
        if (thread != null) thread.interrupt();
        HttpsURLConnection client = active;
        if (client != null) new Thread(client::disconnect, "close-tunnel").start();
        watchdog.shutdownNow();
    }

    static String read(InputStream in, int bound) throws IOException {
        if (in == null) throw new IOException();
        try (InputStream src = in) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] bytes = new byte[2048];
            for (int n; (n = src.read(bytes)) != -1;) {
                if (buf.size() + n > bound) throw new IOException();
                buf.write(bytes, 0, n);
            }
            return buf.toString("UTF-8");
        }
    }

    static long deadline(long now, long limit, Object value) {
        if (value == null || value == JSONObject.NULL) return limit;
        if (!(value instanceof String)) return now;
        Matcher m = TIMEOUT.matcher((String) value);
        if (!m.matches()) return now;
        try {
            long n = Long.parseLong(m.group(1));
            String unit = m.group(2);
            long factor = unit.equals("h") ? 3600000000000L : unit.equals("m") ? 60000000000L
                : unit.equals("s") ? 1000000000L : unit.equals("ms") ? 1000000L : unit.equals("us") ? 1000L : 1L;
            return Math.min(limit, Math.addExact(now, Math.multiplyExact(n, factor)));
        } catch (NumberFormatException | ArithmeticException ignored) { return now; }
    }

    static boolean token(String value) {
        return value != null && value.indexOf(',') < 0 && value.matches("[!-~]{1,4096}");
    }

    private static String hint(HttpsURLConnection client) {
        String one = null;
        for (Map.Entry<String,List<String>> h : client.getHeaderFields().entrySet()) {
            if (!SHARD.equalsIgnoreCase(h.getKey())) continue;
            if (one != null || h.getValue().size() != 1) return null;
            one = h.getValue().get(0);
        }
        return token(one) ? one : null;
    }

    private boolean fresh(JSONObject cmd) {
        try {
            long created = Instant.parse(cmd.getString("created_at")).toEpochMilli();
            return created >= openedMs && created <= System.currentTimeMillis() + 2000;
        } catch (Exception ignored) { return false; }
    }

    JSONObject dispatch(JSONObject cmd, long until) throws JSONException, IOException {
        if (!live(until) || !token(cmd.optString("shard_token"))
                || !"main".equals(cmd.optString("channel", "main"))
                || cmd.optString("request_id").isEmpty()) return null;
        JSONObject body = new JSONObject().put("request_id", cmd.getString("request_id")).put("channel", "main");
        String kind = cmd.optString("command_type");
        if ("session_termination".equals(kind))
            return body.put("resp_code", 204).put("resp_type", "session_termination_response");
        if (!"jsonrpc".equals(kind)) return null;
        JSONObject rpc = cmd.optJSONObject("jsonrpc");
        if (rpc == null || !"2.0".equals(rpc.opt("jsonrpc")) || !(rpc.opt("method") instanceof String)) return null;
        if (!rpc.has("id")) return body.put("resp_code", 202).put("resp_type", "notify_ack");
        if (!(rpc.opt("id") instanceof Number || rpc.opt("id") instanceof String)) return null;
        JSONObject response = evidence.respond(rpc, () -> live(until), fresh(cmd));
        if (!live(until)) return null;
        return body.put("resp_code", 200).put("resp_type", "jsonrpc_response").put("resp_json", response)
            .put("resp_headers", new JSONObject().put("Content-Type", new JSONArray().put("application/json")));
    }

    private static final class Received {
        int code;
        long at;
        String route;
        JSONArray commands;
    }

    private Received request(byte[] payload, String shard, long until) throws IOException, JSONException {
        boolean poll = payload == null;
        String path = poll ? "/poll?limit=1&timeout_ms=10000" : "/response";
        HttpsURLConnection http = (HttpsURLConnection) new URL(BASE + profile.id + path).openConnection();
        active = http;
        ScheduledFuture<?> cancel = null;
        try {
            if (!live(until)) throw new IOException();
            long remaining = until - clock.nanos();
            if (remaining <= 0) throw new IOException();
            cancel = watchdog.schedule(http::disconnect, remaining, TimeUnit.NANOSECONDS);
            int ms = (int) Math.max(1L, remaining / 1_000_000);
            http.setInstanceFollowRedirects(false);
            http.setUseCaches(false);
            http.setConnectTimeout(Math.min(ms, 8_000));
            http.setReadTimeout(Math.min(ms, 20_000));
            http.setRequestMethod(poll ? "GET" : "POST");
            http.setRequestProperty("Authorization", "Bearer " + profile.key);
            http.setRequestProperty("X-Tunnel-Client-Name", "recorder-synthetic-demo");
            http.setRequestProperty("X-Tunnel-Client-Version", "0.1");
            if (shard != null) http.setRequestProperty(SHARD, shard);
            if (!poll) {
                http.setRequestProperty("Content-Type", "application/json");
                http.setDoOutput(true);
                http.setFixedLengthStreamingMode(payload.length);
                if (!live(until)) throw new IOException();
                try (OutputStream out = http.getOutputStream()) {
                    if (!live(until)) throw new IOException();
                    out.write(payload);
                }
            }
            if (!live(until)) throw new IOException();
            Received received = new Received();
            received.code = http.getResponseCode();
            received.at = clock.nanos();
            if (poll && received.code == 200) {
                JSONObject packet = new JSONObject(read(http.getInputStream(), 256 * 1024));
                received.commands = packet.getJSONArray("commands");
            }
            received.route = hint(http);
            return received;
        } finally {
            if (cancel != null) cancel.cancel(false);
            http.disconnect();
            active = null;
        }
    }

    private static final class Reject extends Exception {
        final int code;
        Reject(int code) { this.code = code; }
    }

    private Received exchange(byte[] body, String token, long until)
            throws InterruptedException, IOException, JSONException, Reject {
        for (int i = 0; i < 3 && live(until); i++) {
            try {
                Received received = request(body, token, until);
                int s = received.code;
                if (s == 200 || (body == null && s == 204)) {
                    if (received.route != null) pollHint = received.route;
                    return received;
                }
                if (s == 404 && body != null) return null;
                boolean retryable = s == 429 || (body == null ? s >= 500 : s == 408 || s == 502 || s == 503 || s == 504);
                if (!retryable || i == 2) throw new Reject(s);
            } catch (IOException e) {
                if (i == 2) throw e;
            }
            long delay = ThreadLocalRandom.current().nextInt(500, 1000) << i;
            if (clock.nanos() + delay * 1_000_000 >= until) break;
            Thread.sleep(delay);
        }
        return null;
    }

    @Override public void run() {
        worker = Thread.currentThread();
        String end = "Disconnected. Reload profile to start a new share.";
        try {
            boolean connected = false;
            while (live(expires)) {
                Received batch = exchange(null, pollHint, expires);
                if (batch == null || !live(expires)) break;
                if (!connected) {
                    status.show("Polling accepted · waiting for ChatGPT", false);
                    connected = true;
                }
                if (batch.commands == null) continue;
                for (int i = 0; i < batch.commands.length() && live(expires); i++) {
                    JSONObject cmd = batch.commands.getJSONObject(i);
                    long until = deadline(batch.at, expires, cmd.opt("response_timeout"));
                    JSONObject body = dispatch(cmd, until);
                    if (body == null || !live(until)) continue;
                    Received ack = exchange(body.toString().getBytes(StandardCharsets.UTF_8),
                        cmd.getString("shard_token"), until);
                    if (ack != null && live(until)) status.show(Evidence.receipt(body), false);
                }
            }
            end = "Share ended";
        } catch (Reject reject) {
            end = "Tunnel HTTP " + reject.code + " · check dedicated tunnel and grant";
        } catch (Exception ignored) {
            // Never emit credentials, commands, payloads, IDs or provider exception details.
        } finally {
            worker = null;
            watchdog.shutdownNow();
            if (!stopped) status.show(end, true);
        }
    }
}
