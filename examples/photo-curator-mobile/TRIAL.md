# Self-hosted private trial

The default new hosted-first beta and optional BYOK workflow are described in [Hosted trial](HOSTED_TRIAL.md). This document applies only to the explicitly selected and approved self-hosted server.

## On the iPhone

1. Install the designated internal build in TestFlight. Join the Mac’s private Wi-Fi. On the Mac open **Show Pairing Code**. On the phone scan it, compare the address and provider, and allow Local Network. For a camera alternative use **Copy code** and **Paste** only with Universal Clipboard on your own trusted devices. Close the code window.
2. Tap **Curate Last Weekend**. Allow selected items in Photos. For another weekend use **Choose dates**. Check the count, destination and missing items. Keep audio off. **Offline replay** uses scripted choices. A live review requires a separate OpenAI opt-in. If you enable audio, the paired Mac receives up to six seconds of playable sound per request. Only measured levels go to OpenAI during live review. Offline replay sends nothing to OpenAI. Cancel to keep the selection on the phone.
3. Tap **Allow & start**. Review any requested closer views before sending them. Open **Similar**, compare the alternatives, replace a pick and confirm. Return to **Curated library**, select a pick and choose **Share local media**. The system share sheet handles the destination. Full-size local copies can include sound and location.
4. Reopen a saved review after an interruption. Check Wi-Fi, Local Network and the Mac, then refresh before continuing. After relaunch, backgrounding or a change of limits, check the live terms and grant permission again before choosing an action. You can still share local picks, turn off audio or cancel when permission is missing. If the first reply was interrupted, choose **Check & continue**. Leave audio off to continue silently. If a late reply shows audio still enabled on the Mac, confirm the withdrawal before resuming. Update both devices if either lacks the current permission check. Open cloud-only items yourself in Photos. There is no automatic download, import, original upload or deletion, and no change to Google Photos backup. Marking favorites is a separate, confirmed Photos action.

Use the review’s delete action to erase its records. **Connection → Revoke connection** removes this pairing and all its jobs. **Forget on this phone only** cannot remove server records. A changed certificate requires verification on the Mac and a new pairing. Stop if either the host or provider is unexpected.

## Install on a Mac

The private service runs as the logged-in user while the Mac is awake. Use a single-owner encrypted Mac with a stable address on an isolated private LAN, no forwarding, VPN bridge, public relay or shared logs. Only the configured IPv4 interface address and source subnet are served. No admin privilege, system agent, inbound firewall exception, global proxy or login item for other users is needed. A sleeping Mac, logout, denied firewall prompt or changed address can interrupt access. Restore the approved network instead of widening access.

Use Python 3.14, the Xcode command line tools and the [reviewed source](README.md). From a clean, freshly checked Labs main at the reviewed revision, run the following in this example directory. Set PRIVATE_INTERFACE privately to the Mac’s own IPv4 address with its actual LAN prefix. The installer refuses a public address, a network wider than /16 or a changed configuration in an existing mode. Check that the selected port is unused.

```sh
revision="$(git rev-parse HEAD)"
python3.14 scripts/host.py stage --revision "$revision"
python3.14 scripts/host.py activate --revision "$revision" --address "${PRIVATE_INTERFACE:?address and prefix}"
python3.14 scripts/host.py status
```

Staging reads the backend allowlist from Git and installs pinned requirements in a new version directory. It needs package index access. Activation enables a private login agent and checks health against the local certificate. In Finder, open **Go → Go to Folder** and enter `~/Library/Application Support/PhotoCuratorMobile`. Double-click **Show Pairing Code.command**. Drag an alias to a convenient private location if desired. The command opens a local window. It does not print a code. The server issues a code on demand through a private Unix socket. A new code replaces the previous one, and codes expire after five minutes, one use or service restart. A clipboard manager can retain copied text. Prefer the scanner.

The runtime uses its own release, Python environment, launch configuration and persistent mode directory. After removing the checkout, use the preserved `releases/<revision>/host.py` in that folder for administration. Keep it and the compatible Python installation in place. The certificate expires in one year. Follow the [state retention and identity instructions](backend/README.md) before expiry. A service restart keeps the certificate, device trust, decision ledger, consent state and usage reservations. A turn interrupted after reservation is never submitted automatically. Check usage before a deliberate retry. Temporary evidence expires within 30 minutes of the first accepted upload in a batch, with a ten-second sweep while running and a startup sweep after downtime.

## Updates and recovery

- If the first start fails, confirm the candidate stopped. A failed initial start removes only its newly written configuration once shutdown is verified. Correct the port, address or authorized Keychain reference and retry. Never discard a prior configuration, server identity or spend ledger to change settings. A changed address after trust was established needs separate operator recovery.
- Check `status` and then `restart` on this agent only. The status command checks TLS and the operator socket. It cannot verify phone reachability or model access. Confirm the saved review still opens on the phone.
- For a compatible update, stage the reviewed new main and activate it with the same address and mode. Keep the old release. Activation attempts to restore the prior configuration if the new health check fails. For manual rollback, repeat **activate** with the prior staged revision. Verify **status** and the saved review again. Never replace the ledger with an old copy to recover credit.
- Run `python3.14 scripts/host.py remove` to unload this job and remove its launch and pairing shortcuts. It deliberately preserves private state, limits and staged releases. Verify the agent is absent. Revoke and delete wanted records before removal, or use the backend’s offline **revoke-all** procedure on the correct stopped state with explicit authority. Perform any further data erasure separately. Never uninstall a shared toolchain or change another service.
- The mode directory, login Keychain, pairing screen, private configuration, screenshots containing an address and raw reports stay private. Never include them in a public issue.

## Cost controls

The default is replay and requires no credential. An explicitly enabled managed live server may start disabled for BYOK-only setup, without an operator OpenAI key. Only after explicit billing authorization, use Keychain Access on the host to create a dedicated generic password in the **local login** keychain. Do not use iCloud or a shared product entry. Keep access restricted. Separately put its service and account **references** and the approved integer USD-cent limits in an owner-only JSON file outside source and state. The four fields are `service`, `account`, `jobCents` and `totalCents`. No value containing a key belongs in that file, a launch argument, shell history, logs or a phone. Pass the path with `--live-policy` only to an authorized activation. A missing or inaccessible entry fails closed. A live agent has separate state and requires a fresh pairing.

For a new, explicitly approved managed live state, the private live policy can instead contain
`jobCents`, `totalCents` and `vaultKeyFile` (absolute owner-only regular file outside application
state and source, containing a separately provisioned dedicated Fernet master key).
No operator OpenAI key is required for BYOK-only: the paired phone sees disabled
AI until it deliberately saves its own key via Settings → AI service. To offer
both owner funding and BYOK add the existing paired `service` and `account`
Keychain references; never add just one. This is a private operator setup, not
permission to generate/access a secret, activate live mode or incur charges.
Do not migrate an existing live configuration by recreating its state; changing
a previously installed legacy policy requires separate compatibility/recovery review.
Removing BYOK disables AI without silent owner fallback; read and safe local share/delete remain.
The durable reservation ledger stays the same across funding changes.

One [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) Medium turn reserves 54 US cents before dispatch. Under the [documented standard rates](backend/REVIEWER.md#isolation-limits-and-cost), the entire 1,050,000-token context at the highest cache-write rate with long-context pricing plus 8,192 output tokens costs at most $0.531144. No tool calls or automatic retries are allowed. Recheck the context limit, pricing and project terms before enabling live mode. The reservation model excludes taxes and account-specific premiums. Do not enable live mode when this bound cannot be confirmed.

Actual usage rounds up to a microdollar. The service releases the difference only on validated usage for the same active turn. While a different review is using the remaining credit, blocked transfers report a limit. You can still refresh, cancel or turn off audio. Wait for the other review to finish before resuming from the last accepted request. Turning off the last pending audio request clears staged samples and requires an explicit retry for another turn. Expiry still applies. Unknown charges, revocation during dispatch and crash recovery keep the full reservation. A single SQLite transaction checks the per-review and lifetime limits and records the debit before the worker can dispatch. The total survives deletion, reboot, pairing changes and compatible updates. Recreating live state would discard that protection. Never reset it to retry. Use provider controls as an additional safeguard. A new review needs at least one full reservation available. If credit runs low, keep the selection open and tap **Check balance again** after the other review finishes. An explicit refusal of creation returns to the selection. A lost reply preserves one interrupted record to check before retrying. The phone shows limits before consent and measured cost in **Sound & transfer**.
