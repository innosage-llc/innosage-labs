# Photo Curator Mobile

In the internal build, choose similar photos and tap **Analyze**. InnoSage pays
for the review. Compare a suggested pick, keep it or swap it, then reopen the
review and share the chosen photo locally. See [internal access](HOSTED_TRIAL.md).
The unconfigured build retains private Mac pairing and **Curate Last Weekend**.
Check what will be sent and choose **Allow & start**. Review up to nine photos and Live Photos plus video picks,
compare a burst, change the winner and share from the phone. Check the
reviewed count and missing items before deciding what to keep.

The [iPhone app](ios/) handles Photos access, local previews, playback and
output. The [server](backend/) holds decisions and runs either a free
synthetic replay or the [Photo Curator v2.1 review skill](backend/review_support/SKILL.md)
through the official Codex SDK and private App Server. No InnoSage account,
relay or hosting is required for the self-hosted path. The private hosted path is subject to separate deployment and real-provider approval; it is not a public service. Optional personal-key funding remains available only on explicitly selected self-hosted services.

<p>
  <img src="walkthrough/01-review.png" width="30%" alt="Sunny Park with 11 items reviewed, eight photos and three videos">
  <img src="walkthrough/02-compare.png" width="30%" alt="A sharp portrait beside a blurred alternative and the Replace with a002 control">
  <img src="walkthrough/03-restored.png" width="30%" alt="After relaunch, the second portrait appears first with a lock">
</p>

*Compact iPhone Simulator, synthetic replay. The second portrait stays
locked after the app relaunches.*

## Private trial

For the hosted-first real-beta scope and deployment gates, see [Hosted trial](HOSTED_TRIAL.md) and [hosted wire contract](contracts/HOSTED.md).
For the self-hosted Mac login agent, read [Installation and recovery](TRIAL.md).
For the iPhone journey, use the [first-run guide](TRIAL.md#on-the-iphone).
The [release checklist](RELEASE.md) separates offline checks from actual signing,
upload, processing and tester availability.

## Try the free demo

Use a Mac with Xcode, an installed iOS 18+ Simulator runtime, Python 3.14,
FFmpeg and at least 40 GiB free. Keep [the adjacent v2.1 example](../is-photo-curator-v2.1/)
in this checkout. Start from the Labs root in an interactive terminal.

```sh
cd examples/photo-curator-mobile
python3.14 -m venv .venv
. .venv/bin/activate
python -m pip install -r backend/requirements.txt
python -m pip check
python -m backend.smoke
python ios/verify.py --demo --device large
```

The launcher builds a real app, provisions a fresh simulator and starts
a private HTTPS service on loopback. The sample uses only generated media.
Keep the terminal open. If Xcode opens Device Hub, select the booted
**Weekend-large** device. No camera, personal library or API key is needed.

1. Tap **Use simulator code**, check the address and **Offline replay**, and
   tap **Pair with Mac**. The one-use code expires in five minutes.
2. Start the weekend with audio off. Watch the analysis reach **11 / 11**.
   Open the first event to browse its scenes. Return to all events, then
   use **Similar** to compare the portrait with its alternatives.
3. Replace the portrait with a002 and confirm. Quit and reopen the app.
   Open the saved review and check the lock. Under **Time**, filter to
   **Videos** and play a highlight. Check **Sound & transfer** for usage.
4. In **Feedback**, try “Favor quiet moments” and reassess. Check the lock
   again. In **Curated library**, select a single item for export and
   choose **Share local media**. Dismiss the system sheet to stay local.
5. Press Return in the terminal to dispose of this simulator and server.

The fixture server replays scripted choices. It never contacts OpenAI.
The [automated verification guide](VERIFICATION.md) covers the small and
110-item cases, the real SDK with a synthetic provider, desktop comparisons,
negative checks and evidence collection.

## Pair a physical iPhone

Use a trusted, isolated test network and only media you intend to share.
Install the **Weekend** scheme from [the iOS project](ios/README.md) with
your own development signing settings. On the Mac, set `PRIVATE_IPV4` to
its specific reachable private address. Use an independent, private state
directory per server, mode and address. Keep its contents off shared disks.

```sh
python -m backend.server --state .state/phone --host "${PRIVATE_IPV4:?choose a private LAN address}" \
  --port 8743 --mode fixture
```

Scan the terminal QR directly with **Scan pairing code**. Confirm the exact
host and provider on the phone. Grant only the Photos access you need.
Use **Choose dates** to limit the visible set to test items. The simulator
sample is available only in the simulator. With other assets, fixture mode
demonstrates the flow using generic choices. Stop the foreground server with
Ctrl-C. See [health checks, re-pairing and recovery](backend/README.md).

For real AI judgment, read the [live review and cost guide](backend/REVIEWER.md)
first. This path requires separate provider authorization and can incur charges.
Have the server owner inject an OpenAI API key into the server environment
only. Start a separate service, then pair explicitly with **OpenAI**.

```sh
python -m backend.server --state .state/live-phone --host "${PRIVATE_IPV4:?choose a private LAN address}" \
  --port 8743 --mode live --job-cents "${JOB_CENTS:?set an authorized limit}" \
  --total-cents "${TOTAL_CENTS:?set an authorized limit}"
```

Live review uses **GPT-6 Luna** with medium reasoning. For a choice that
depends on fine focus or texture, use **Feedback → Compare fine detail**,
select two to eight unlocked photos and describe the preference. Review
the two finalists before approving any requested details. If the agent
cannot support a winner, the earlier choices stay in place. Ordinary
reassessment still allows a decision based on previews alone.

Use the same [v1 contract](contracts/README.md) for each deployment. Keep
identities, tokens, databases, secrets and network boundaries independent.
There is no consumer account login, automatic failover, public hosted signup,
public App Store listing or external testing in this example.

## What moves and what stays

| Stage | Data and control |
| --- | --- |
| Choose | Local capture dates, visible assets and availability. Last weekend means the last completed local Saturday and Sunday. Up to 31 days and 128 items. The phone never asks Photos to download missing items. |
| Approve | Check host, provider and optional sound. The server gets aliases, relative days, minutes, kinds and durations. The phone keeps its private Photos mapping. |
| Review | Send reduced, upright JPEGs and timed frames, then only requested detail, short sampled clips or explicitly authorized sound. The Live Photo still and paired motion count once. No original uploads, location metadata, album or original filename. Faces, text and sensitive details can still be visible. |
| Live processing | The selected server sends authorized evidence, review instructions, prior context and optional numeric sound levels to OpenAI. The model sees sampled frames and cannot listen to the audio. See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) for separate provider retention. |
| Recover | Temporary evidence expires 30 minutes after the batch’s first upload or earlier on acceptance, cancellation or deletion. Decisions survive disconnection, restart and loss of the model thread. Pending requests, gaps and uncertain charges stay visible. Check provider usage before retrying. |
| Deliver | Export the decision report without media, explicitly mark favorites, or share local copies. Copies may include sound and location. The share destination and Photos sync are separate choices. This app does not manage Google Photos backups. |
| Forget | Delete the review to remove its local and server records. Revoking the connection removes all of that pairing’s jobs. Export wanted reports first. Deletion cannot withdraw prior provider calls or shared copies. |

If the QR expires, restart the service on the same origin and state directory.
For a changed pin, verify the server in person and re-pair. If Photos access
changes, restore the relevant permission or source locally and check again.
If the gate fails, consult [verification](VERIFICATION.md) and the private Xcode
result bundles before retrying. Never publish credentials, pairing files,
state, unreviewed logs or personal media.

## Source and license

[MIT](LICENSE), © 2026 InnoSage LLC. See [provenance and dependency notices](NOTICES.md).
The license covers the example’s owned material. Other projects, installed
tools and services retain their terms.
