package co.innosage.labs.airecorder.mcpdemo;

import java.io.IOException;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Read-only MCP surface for exactly one known synthetic source. No path, URI, timestamp or range arguments. */
final class Evidence {
    interface FrameReader { String jpegAt(int movieMs) throws IOException; }
    interface Permit { boolean live(); }
    static final int[] VISUAL_MS = {1500, 2500, 3500};
    private static final String[] TIMES = {
        "00:00:00,100 --> 00:00:00,900", "00:00:01,000 --> 00:00:04,000",
        "00:00:04,500 --> 00:00:07,000", "00:00:07,500 --> 00:00:08,900"
    };
    private static final String CUES = "recorder_cues";
    private static final String FRAMES = "recorder_frames";
    private final String share = UUID.randomUUID().toString();
    private final String srt;
    private final FrameReader reader;
    private boolean disclosed;
    private boolean framesSent;

    Evidence(String srt, FrameReader reader) throws IOException {
        // Reject a shifted or replaced timeline rather than resolving a cue against a different movie.
        String[] blocks = srt.trim().split("\\n\\n");
        if (blocks.length != TIMES.length) throw new IOException();
        for (int i = 0; i < blocks.length; i++) {
            String[] lines = blocks[i].split("\\n");
            if (lines.length != 3 || !lines[0].equals(Integer.toString(i + 1))
                    || !lines[1].equals(TIMES[i])) throw new IOException();
        }
        this.srt = srt.trim();
        this.reader = reader;
    }

    private static JSONObject text(String value) throws JSONException {
        return new JSONObject().put("type", "text").put("text", value);
    }

    private static JSONObject tools() throws JSONException {
        JSONArray tools = new JSONArray();
        for (String name : new String[]{CUES, FRAMES}) {
            boolean frames = FRAMES.equals(name);
            JSONObject props = new JSONObject();
            JSONArray required = new JSONArray();
            if (frames) {
                props.put("share_id", new JSONObject().put("type", "string"));
                props.put("cue_id", new JSONObject().put("type", "integer").put("minimum", 1).put("maximum", 4));
                required.put("share_id").put("cue_id");
            }
            tools.put(new JSONObject().put("name", name)
                .put("description", frames
                    ? "Read visual evidence for ONE ambiguous cue in this synthetic recording. Use its share_id and cue_id. Never infer from paused or missing frames."
                    : "Get the currently shared synthetic SRT and share_id. Call first; request frames only when the words do not identify the referent.")
                .put("inputSchema", new JSONObject().put("type", "object").put("properties", props)
                    .put("required", required).put("additionalProperties", false))
                .put("annotations", new JSONObject().put("readOnlyHint", true)
                    .put("destructiveHint", false).put("openWorldHint", false)));
        }
        return new JSONObject().put("tools", tools);
    }

    private static JSONObject rpcError(JSONObject reply, int code) throws JSONException {
        return reply.put("error", new JSONObject().put("code", code)
            .put("message", code == -32601 ? "Method not found" : "Invalid request or parameters"));
    }

    private static JSONObject result(JSONObject reply, JSONArray content, boolean error) throws JSONException {
        return reply.put("result", new JSONObject().put("content", content).put("isError", error));
    }

    private static JSONObject note(JSONObject reply, String message, boolean error) throws JSONException {
        return result(reply, new JSONArray().put(text(message)), error);
    }

    JSONObject respond(JSONObject rpc, Permit permit, boolean fresh) throws JSONException, IOException {
        if (!permit.live()) throw new IOException();
        JSONObject reply = new JSONObject().put("jsonrpc", "2.0").put("id", rpc.get("id"));
        String method = rpc.optString("method");
        JSONObject params = rpc.optJSONObject("params");
        if ("initialize".equals(method)) {
            String v = params == null ? "" : params.optString("protocolVersion");
            if (!v.matches("2024-11-05|2025-03-26|2025-06-18|2025-11-25")) v = "2025-11-25";
            return reply.put("result", new JSONObject().put("protocolVersion", v)
                .put("capabilities", new JSONObject().put("tools", new JSONObject()))
                .put("serverInfo", new JSONObject().put("name", "recorder-synthetic").put("version", "0.1")));
        }
        if ("ping".equals(method)) return reply.put("result", new JSONObject());
        if ("tools/list".equals(method)) return reply.put("result", tools());
        if (!"tools/call".equals(method)) return rpcError(reply, -32601);
        if (!fresh || params == null) return rpcError(reply, -32602);
        JSONObject args = params.has("arguments") ? params.optJSONObject("arguments") : new JSONObject();
        if (args == null) return rpcError(reply, -32602);
        String tool = params.optString("name");
        if (CUES.equals(tool) && args.length() == 0) {
            disclosed = true;
            return note(reply, "Synthetic SRT. share_id=" + share + "\n" + srt, false);
        }
        if (!FRAMES.equals(tool) || !disclosed || args.length() != 2 || !share.equals(args.opt("share_id"))
                || !(args.opt("cue_id") instanceof Integer)) return rpcError(reply, -32602);
        int cue = args.getInt("cue_id");
        if (cue < 1 || cue > 4) return rpcError(reply, -32602);
        if (cue == 3) return note(reply, "Cue 3: camera paused. No visual evidence. Ask for clarification.", false);
        if (cue != 2) return note(reply, "No frames authorized for this cue.", false);
        if (framesSent) return note(reply, "Frame budget used. No further images this session.", true);

        JSONArray chunks = new JSONArray();
        for (int ms : VISUAL_MS) {
            if (!permit.live()) throw new IOException();
            String data = reader.jpegAt(ms);
            if (!permit.live()) throw new IOException();
            if (data == null || data.isEmpty() || data.length() > 256 * 1024) throw new IOException();
            chunks.put(text("Cue 2, movie PTS " + ms + " ms"));
            chunks.put(new JSONObject().put("type", "image").put("mimeType", "image/jpeg").put("data", data));
        }
        framesSent = true;
        // Do not set structuredContent: some hosts prefer serialized text over mixed image blocks.
        return result(reply, chunks, false);
    }

    static String receipt(JSONObject body) {
        JSONObject rpc = body.optJSONObject("resp_json");
        JSONObject r = rpc == null ? null : rpc.optJSONObject("result");
        if (r == null) return "Handshake or error acknowledged";
        if (r.has("tools")) return "Tool list delivered";
        JSONArray blocks = r.optJSONArray("content");
        if (blocks == null || blocks.length() == 0) return "Handshake acknowledged";
        if (blocks.length() == 6) return "3 frames delivered · cue 2";
        return blocks.optJSONObject(0).optString("text").startsWith("Synthetic SRT.")
            ? "4 cues delivered" : "No visual evidence sent";
    }
}
