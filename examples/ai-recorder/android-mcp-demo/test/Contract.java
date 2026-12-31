package co.innosage.labs.airecorder.mcpdemo;

import java.net.*;
import java.io.*;
import java.security.cert.Certificate;
import java.time.Instant;
import java.util.*;
import java.nio.file.*;
import javax.net.ssl.HttpsURLConnection;
import org.json.*;

public final class Contract {
    static String srt;
    static int checks;
    static final String ID = "tunnel_" + "x".repeat(32);
    static final String KEY = "testonly".repeat(5);
    static final String PROFILE = "{\"tunnel_id\":\"" + ID + "\",\"runtime_key\":\"" + KEY + "\"}";
    static int reads;
    static long now = 1;
    static Tunnel running;

    static void check(boolean expected) {
        checks++;
        if (!expected) throw new AssertionError("Unexpected test result #" + checks);
    }

    static JSONObject command(String method, int id) throws Exception {
        return new JSONObject().put("request_id", "rid" + id).put("shard_token", "request" + id)
            .put("created_at", Instant.now().toString()).put("command_type", "jsonrpc")
            .put("jsonrpc", new JSONObject().put("id", id).put("jsonrpc", "2.0").put("method", method));
    }

    static JSONObject call(int id, String name, JSONObject inputs) throws Exception {
        JSONObject c = command("tools/call", id);
        c.getJSONObject("jsonrpc").put("params", new JSONObject().put("name", name).put("arguments", inputs));
        return c;
    }

    static JSONObject frames(int id, String share, int cue) throws Exception {
        return call(id, "recorder_frames", new JSONObject().put("share_id", share).put("cue_id", cue));
    }

    static String share(JSONObject body) throws Exception {
        String sent = body.getJSONObject("resp_json").getJSONObject("result")
            .getJSONArray("content").getJSONObject(0).getString("text");
        check(sent.endsWith(srt.trim()) && !sent.contains(KEY));
        return sent.split("share_id=")[1].split("\\n")[0];
    }

    static void bad(JSONObject r) throws Exception {
        check(r.getJSONObject("resp_json").getJSONObject("error").getInt("code") == -32602);
    }

    static Tunnel create() throws Exception {
        Evidence evidence = new Evidence(srt, ms -> {
            check(ms == 1500 || ms == 2500 || ms == 3500);
            reads++;
            return "SGVsbG8="; // sentinel, not a decoder test
        });
        return new Tunnel(new Tunnel.Profile(PROFILE), evidence, () -> now, (s, done) -> {
            check(!s.contains(KEY) && !s.contains(ID) && !s.contains("SGVsbG8"));
            if (done) end = s;
        });
    }

    static void verifySurface() throws Exception {
        Tunnel t = create();
        long until = 500;
        JSONObject init = t.dispatch(command("initialize", 7), until);
        check(init.getJSONObject("resp_json").getInt("id") == 7);
        check(init.getJSONObject("resp_headers").getJSONArray("Content-Type").getString(0).equals("application/json"));
        JSONObject schema = t.dispatch(command("tools/list", 2), until);
        check(schema.getJSONObject("resp_json").getJSONObject("result").getJSONArray("tools").length() == 2);
        check(!schema.toString().contains("share_id="));
        JSONObject notify = command("notifications/initialized", 15);
        notify.getJSONObject("jsonrpc").remove("id");
        check(t.dispatch(notify, until).getString("resp_type").equals("notify_ack"));
        check(t.dispatch(command("x", 1).put("command_type", "session_termination"), until).getInt("resp_code") == 204);
        check(t.dispatch(command("x", 1).put("command_type", "unknown"), until) == null);
        check(t.dispatch(command("x", 1).put("channel", "harpoon"), until) == null);
        check(t.dispatch(command("x", 1).put("shard_token", "bad\r\nheader"), until) == null);
        check(t.dispatch(command("x", 1), 1) == null);
        bad(t.dispatch(call(1, "recorder_cues", new JSONObject()).put("created_at", "2000-01-01T00:00:00Z"), until));
        bad(t.dispatch(call(1, "recorder_cues", new JSONObject().put("path", "unknown")), until));
        bad(t.dispatch(call(1, "library", new JSONObject()), until));
        String id = share(t.dispatch(call(4, "recorder_cues", new JSONObject()), until));
        bad(t.dispatch(frames(5, id + "x", 2), until));
        bad(t.dispatch(frames(6, id, 5), until));
        bad(t.dispatch(call(6, "recorder_frames", new JSONObject().put("share_id", id).put("cue_id", 2)
            .put("path", "unknown")), until));
        JSONObject paused = t.dispatch(frames(7, id, 3), until);
        check(paused.toString().contains("camera paused") && !paused.toString().contains("image/jpeg"));
        check(t.dispatch(frames(8, id, 1), until).toString().contains("No frames"));
        check(reads == 0);
        JSONObject payload = t.dispatch(frames(9, id, 2), until);
        JSONObject result = payload.getJSONObject("resp_json").getJSONObject("result");
        check(!result.has("structuredContent") && reads == 3);
        JSONArray content = result.getJSONArray("content");
        check(content.length() == 6);
        for (int i = 0; i < 3; i++) {
            check(content.getJSONObject(2*i).getString("text").contains((1500+i*1000) + " ms"));
            check(content.getJSONObject(2*i+1).getString("type").equals("image"));
        }
        check(t.dispatch(frames(10, id, 2), until).toString().contains("budget") && reads == 3);
        t.stop();
        check(t.dispatch(command("tools/list", 11), until) == null);
        Tunnel again = create();
        String next = share(again.dispatch(call(12, "recorder_cues", new JSONObject()), until));
        check(!next.equals(id));
        bad(again.dispatch(frames(13, id, 2), until));
        again.stop();
        Tunnel mid = new Tunnel(new Tunnel.Profile(PROFILE), new Evidence(srt, ms -> {
            now = until; return "QQ==";
        }), () -> now, (s,d) -> {});
        String shared = share(mid.dispatch(call(14, "recorder_cues", new JSONObject()), until));
        try { mid.dispatch(frames(15, shared, 2), until); throw new AssertionError(); }
        catch (IOException expected) { check(true); }
        mid.stop();
    }

    static String end;
    static int step;
    static String grant;
    static int scenario;

    // Intercepts every HTTPS request in this JVM before DNS; any unexpected path, header or data fails.
    static final class Fake extends HttpsURLConnection {
        private final ByteArrayOutputStream body = new ByteArrayOutputStream();
        private String response;
        Fake(URL url) { super(url); }
        @Override public void connect() {}
        @Override public void disconnect() {}
        @Override public boolean usingProxy() { return false; }
        @Override public String getCipherSuite() { return null; }
        @Override public Certificate[] getLocalCertificates() { return null; }
        @Override public Certificate[] getServerCertificates() { return null; }
        @Override public OutputStream getOutputStream() { return body; }
        @Override public InputStream getInputStream() { return new ByteArrayInputStream(response.getBytes()); }
        @Override public Map<String,List<String>> getHeaderFields() {
            return Collections.singletonMap("x-tunnel-shard-token", List.of("route" + step));
        }
        @Override public int getResponseCode() {
            try {
                check(url.getHost().equals("api.openai.com") && !getInstanceFollowRedirects() && !getUseCaches());
                check(getRequestProperty("Authorization").equals("Bearer " + KEY));
                String token = getRequestProperty("X-Tunnel-Shard-Token");
                step++;
                if (scenario == 1) return 302;
                if (scenario == 2) return 403;
                if (scenario == 3) { now += Tunnel.DURATION_MS * 1_000_000L; return 204; }
                if (step == 1) { check(token == null); return 204; }
                if (step == 7) { now += Tunnel.DURATION_MS * 1_000_000L; return 204; }
                if (step == 3 || step == 5 || step == 6) {
                    check(url.getPath().equals("/v1/tunnels/" + ID + "/response") && getRequestMethod().equals("POST"));
                    int id = step == 3 ? 8 : step == 5 ? 9 : 10;
                    check(token.equals("request" + id));
                    String serialized = body.toString("UTF-8");
                    check(!serialized.contains(KEY) && !serialized.contains("shard_token"));
                    JSONObject posted = new JSONObject(serialized);
                    check(posted.getString("request_id").equals("rid" + id));
                    if (step == 3) grant = share(posted);
                    if (step == 5) check(serialized.contains("SGVsbG8="));
                    if (step == 6) check(!serialized.contains("SGVsbG8=") && serialized.contains("camera paused"));
                    return 200;
                }
                if (step == 2 || step == 4) {
                    check(url.getPath().equals("/v1/tunnels/" + ID + "/poll") && getRequestMethod().equals("GET"));
                    check(token.equals("route" + (step-1)));
                    JSONArray commands = new JSONArray();
                    if (step == 2) {
                        commands.put(command("tools/list", 91).put("response_timeout", "0s"));
                        commands.put(call(8, "recorder_cues", new JSONObject()).put("response_timeout", "5s"));
                    } else {
                        commands.put(frames(9, grant, 2));
                        commands.put(frames(10, grant, 3));
                    }
                    response = new JSONObject().put("commands", commands).toString();
                    return 200;
                }
                throw new AssertionError("Unexpected network hop");
            } catch (Exception e) { throw new AssertionError(e); }
        }
    }

    public static void main(String[] args) throws Exception {
        srt = Files.readString(Path.of("fixture", "demo.srt"));
        check(Tunnel.token("Abc_.-99+/=") && !Tunnel.token("two,values") && !Tunnel.token("x x"));
        check(Tunnel.deadline(2, 9000, "2us") == 2002);
        check(Tunnel.deadline(2, 9000, "0s") == 2);
        check(Tunnel.deadline(2, 9000, "15s") == 9000);
        check(Tunnel.deadline(2, 9000, "1.5s") == 2);
        check(Tunnel.deadline(2, 9000, null) == 9000);
        check(Tunnel.deadline(2, 9000, "9223372036854775807h") == 2);
        for (String invalid : new String[]{PROFILE.replace(ID, "../x"), PROFILE.replace(KEY, "fake"),
                PROFILE.replace("}", ",\"host\":\"bad\"}")}) {
            try { new Tunnel.Profile(invalid); throw new AssertionError(); }
            catch (JSONException expected) { check(true); }
        }
        try { new Evidence(srt.replace("04,500", "02,500"), null); throw new AssertionError(); }
        catch (IOException expected) { check(true); }
        verifySurface();
        URL.setURLStreamHandlerFactory(p -> new URLStreamHandler() {
            @Override protected URLConnection openConnection(URL url) {
                if (!p.equals("https")) throw new AssertionError();
                return new Fake(url);
            }
        });
        for (scenario = 0; scenario < 4; scenario++) {
            step = 0;
            end = null;
            now = 1000;
            running = create();
            running.run();
            if (scenario == 0) check(step == 7 && reads == 6);
            else check(step == 1 && end != null && end.contains(new String[]{"", "302", "403", "ended"}[scenario]));
        }
        System.out.println("PASS: " + checks + " checks; mocked HTTPS only, no device, no live service");
    }
}
