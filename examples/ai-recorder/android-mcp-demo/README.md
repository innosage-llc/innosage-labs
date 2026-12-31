# AI Recorder: one-phone visual evidence spike

**Synthetic Android debug prototype only.** This standalone application has a distinct package ID.
It cannot open Recorder's Library, microphone, camera, file paths or account data. No public server,
USB, second computer, other installed helper or local web listener is needed at demonstration time.
It uses an OpenAI-hosted private tunnel, not offline AI. This is neither a public plugin release nor
a claim that the standard ChatGPT Android client supports the private plugin.

**Decision this demo should settle.** Can a user ask about “this” and “that” in a synthetic subtitle
and get a correct, time-cited answer from actual phone-decoded frames, without uploading a movie?
There are two hard gates: authenticated Android polling and model-visible images in the stock ChatGPT
Android app. A compiled APK, local decoder check, visible plugin, HTTP success or browser result is
not enough. Stop here if either gate fails. Do not expose a public server as a workaround.

## Setup for a single trusted tester

1. Use a private, isolated test workspace only. The owner needs permission for
   [custom MCP servers](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
   and [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels).
   On the web, verify **Plugins → + → Add custom MCP server → Tunnel** is available. Registration
   is web-only. Setting it up does not guarantee availability in the Android app. If the Android
   app cannot invoke the registered tool, record that as a failed gate, not a pass on web.
2. In [Platform tunnel settings](https://platform.openai.com/settings/organization/tunnels) provision
   one **dedicated** private test tunnel associated with that ChatGPT workspace and the appropriate
   Platform organization. Keep other clients off it. Only the owner manages permissions. No production
   tunnels, ordinary personal keys, app-wide credentials, shared workspaces or customer data.
   Do not proceed unless an isolated disposable test principal with only Tunnels Read + Use is
   available. A tunnel ID is not authorization. The runtime credential is sensitive even if
   account-level permissions are restricted. No reusable developer key belongs in a distributed
   app; see [OpenAI key safety](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety).
3. The tester privately provisions this local JSON document on their own trusted phone, outside
   chat, the repo, the APK, shared storage and cloud sync. Use a provider that offers a local
   file via the Android system picker. Never paste its contents in messages or issue reports.
   This prototype is unsuitable for distributing credentials to other users.

       {"tunnel_id":"<dedicated test tunnel ID>","runtime_key":"<temporary restricted test credential>"}

   The app reads only the selected profile into volatile memory. It never saves the URI, profile
   or credential, but cannot delete or secure the external document. A debug APK is inspectable.
   Remove the document and revoke the test credential after testing. If there is no approved safe
   provisioning path, test the offline decoder only; do not substitute a general API key.
4. Install the separately named **Recorder MCP Demo** APK (Android 10+). Verify the published
   SHA-256 before installing. Each build uses a fresh debug signer: to replace another demo build,
   remove only that demo, **not** AI Recorder. Wait for **Local check passed**; the images lower
   down are the private answer key. Loading a profile does not start sharing.
5. During one-time setup keep the demo visible while registering the plugin through ChatGPT Web:
   select **Load local demo profile → Share with AI**, then select the dedicated tunnel in the
   registration form. This synthetic tool has no second end-user authentication layer. Use
   **No authentication** only for this isolated single-tester setup; anyone with access to that
   tunnel/plugin can read the synthetic example during the grant. No public publication.
   If this option is not permitted, stop. Finish registration, install privately, and press **Stop**.

## Verification on one Android Fold

1. With Wi-Fi and USB off, use split screen: **Recorder MCP Demo** and the standard **ChatGPT** app.
   Load the profile and tap **Share with AI**. Wait for **Polling accepted** or a handshake receipt.
   A 401/403 is a credential or permission failure, not proof the plugin is broken. Check automatic
   phone time. Discovery can take one long poll.
2. Start a fresh regular chat and explicitly select the private plugin. Do not upload a file, share
   a screenshot, describe the answer or switch to another host. Ask:

   > Read the shared subtitles. Which invoice was discussed? Use only words for this question.

   Expect invoice 42, with a **4 cues delivered** receipt and no frames. Then ask:

   > At cue 2, what did “this” and “that” refer to? Fetch the visual evidence. Identify the
   > tapped button, exact message and five-digit code, citing the actual frame times. What
   > does the last subtitle correct? Can you tell what the speaker meant at cue 3?

   Compare the returned answer against the three local frames. The marked button at 2500 ms
   and number at 3500 ms vary by build; neither appears in text returned by the tool. The answer
   must include the correction and abstain for cue 3, where capture was paused. A plausible answer
   that lacks the correct visual-only number is not a pass. Repeat with a different build in a
   fresh chat for stronger evidence.
3. Tap **Stop**. In another fresh chat request new evidence. No fresh read should succeed.
   Repeat using screen-off and a five-minute expiry. Dropping connectivity must not cause any
   access after the grant expires. Stop cannot recall delivered content or erase chat history.
   A brief transport retry may occur while a grant remains open. Restarting requires explicit consent.

## Boundaries and checks

The fixture has one 9-second synthetic, all-intra H.264 track and a four-cue SRT. No audio. Only
cue 2 may return frames, once, at 1500, 2500 and 3500 ms. Cue 3 has no visual evidence. A media
extractor verifies actual presentation timestamps against the fixture index before indexed decoding;
this is not a decoder for arbitrary customer videos. No file listing, range, path, write, camera or
microphone tools. The owner must consent again after stop, expiry, screen-off or losing visibility.
Selected synthetic subtitles and up to three JPEGs traverse OpenAI; the MP4 stays local.
[The tunnel does not provide local-only auth or data processing](https://github.com/openai/tunnel-client/blob/243c92a90a150bb2623aaeb5bb4cb36fc1d223a5/docs/architecture.md).

This is a minimal Android implementation of the
[pinned wire protocol](https://github.com/openai/tunnel-client/blob/243c92a90a150bb2623aaeb5bb4cb36fc1d223a5/docs/protocol.md)
(SHA-256 7c3ce3a4e6b271004b14b4ffda23d873ab7cd7fbeaee29d3789a3e996b590d23).
Only fixed outbound HTTPS to api.openai.com. Serial main-channel polling, stateless JSON-RPC,
no dynamic redirect, OAuth proxy, Cloudflare companion, discovery of user profiles or autonomous
account operations. Routing corrections, unsupported deadlines and most permanent failures
fail closed. The short-lived random share identifier prevents use across grants; it does not
identify a user. Never adapt this unreviewed test authentication flow to real recordings.

From this directory, use JDK 17, Android build tools 36.0.0 and platform 36 via ANDROID_HOME,
FFmpeg with libx264, ffprobe, Python 3 and zip. No Expo, Metro, Gradle, publisher or release signer.

- `./test.sh`: JVM tests with intercepted HTTPS, no provider calls. Downloads a checksum-pinned
  host-only Android JSON implementation unless ANDROID_JSON_JAR points to an existing copy.
- `./build.sh`: from a clean committed demo directory, generate the fixture and self-signed debug APK
  in a fresh temporary directory. The random pixels and signer mean rebuilds have a different hash.
- `python3 verify.py /absolute/path/to/demo.apk`: verify packaging, permissions, timing and decoded
  frames, including all black frames. This is not Android runtime verification.

This experiment deliberately leaves the production Android, iOS and Web surfaces untouched.
Do not merge or ship as an application feature. Revisit an authenticated per-recording integration
only after both hard gates pass and the owner approves the next scope.
