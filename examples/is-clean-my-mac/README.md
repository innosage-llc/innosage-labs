# is-clean-my-mac

**Free enough space to keep working.** Ask “What can I
clean up?” for a quick, read-only review of old downloads and build output.
See what a rebuild or rollback would cost before deciding. The tool never
deletes cleanup candidates.

Xcode simulator devices can accumulate during routine development. A Git
database at the root of your home directory can grow quietly, too. This
example uses [Mole](https://github.com/tw93/Mole) to track both on macOS and
writes a review when either grows or the startup disk runs low.

## Install or update with your agent

Paste this into a chat with an agent that can run local commands on your Mac.

```text
Set up the current InnoSage is-clean-my-mac on this Mac. Follow https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-clean-my-mac/llms.txt to install or update what’s needed, then show me the user manual.
```

The agent checks what's installed, shows the plan, applies it, and verifies
the manual. A fresh setup is on demand. Updates preserve the current schedule.
Add “monitor my disk every 15 minutes” for capacity warnings, or “enable
daily checks” for daily folder reviews. Choose one schedule at a time.
The optional monitor samples capacity at load. Setup never cleans files.

After setup, select **`$is-clean-my-mac`** in a fresh local Codex chat.
The installer places the skill at `~/.agents/skills/is-clean-my-mac/SKILL.md`.

The retired prototype's installer and exact-cache deletion workflow are
available in [Git history](https://github.com/innosage-llc/innosage-labs/tree/9392290ea356ec2773f5ac2f6d64eddedfe78446/examples/is-clean-my-mac).

## 6. Check machine health

Use the installed scripts or run them from this example directory.

```sh
cd "$HOME/Library/Application Support/InnoSage Disk Watch"
python3 disk_watch.py health
python3 disk_watch.py health --watch --interval 900 --reserve-gb 150 --swap-gb 20
```

The second command repeats in the foreground until Ctrl-C. It shows changes
in free space, swap use and large resident processes between samples. The example
values are the defaults. Adjust them to the machine. Thresholds apply to
this invocation only. The read-only report shows disk headroom, physical RAM,
pressure, swap, CPU idle, top resident processes and Time Machine configuration.
Unknown readings can mean unavailable commands or incomplete permissions.
A configured destination does not prove that a recent backup succeeded.

## 7. Recover machine health

Try `python3 disk_watch.py recover --reserve-gb 200`. Start with the first
applicable step. For example, if swap is high with normal pressure, compare
another sample after builds finish. RSS cannot tell you how much disk swap
belongs to one process. Confirm active workers and dependencies independently.
For space recovery follow the Quick review below. Verify jobs and compare
readings after every approved change. Recovery never restarts or stops services.

## 8. Prevent resource accumulation

`python3 disk_watch.py prevent` checks the existing disk schedule and lists
managed scratch jobs. For ongoing disk alerts see Monitor available space.
For jobs that can discard all temporary output, try this isolated example.

```sh
export SCRATCH_HELPER="$HOME/Library/Application Support/InnoSage Disk Watch/build_scratch.py"
python3 "$SCRATCH_HELPER" run -- sh -ec '
  echo "$BUILD_SCRATCH_DIR"
  echo example > "$BUILD_SCRATCH_DIR/intermediate"
  python3 "$SCRATCH_HELPER" join "$BUILD_SCRATCH_ID" -- cat "$BUILD_SCRATCH_DIR/intermediate"
'
python3 disk_watch.py prevent
```

Expect “example” and no remaining entry for this run. Each foreground
consumer holds a shared lock. The last release removes the private job
directory even on failure. Join before the original job exits. Use only
trusted commands. Save evidence and release artifacts outside scratch
before release. Never put worktrees or persistent data there.

For Xcode use `-derivedDataPath "$BUILD_SCRATCH_XCODE"` inside the job.
If a disposable simulator is needed, check free space and call
`python3 "$SCRATCH_HELPER" create-ios LABEL DEVICE_TYPE_ID RUNTIME_ID`
inside the wrapper. Only the recorded UUID with matching job prefix is
eligible for teardown. Android jobs can create and launch a new AVD with
`ANDROID_AVD_HOME="$BUILD_SCRATCH_AVD_HOME"` and snapshots disabled.
Stop and wait for that emulator before releasing the lease. Detached processes
are unsupported. A crash, inherited handle or failed teardown may leave data
under `~/Library/Caches/Disk Watch Build Scratch`. Check open files and
owners before considering a separate cleanup. No orphan sweeper runs.

## 9. Enable Mac Health Guardian

After updating, try “$is-clean-my-mac enable Mac Health Guardian for seven
days with a 20% disk reserve”. Or use the installed runtime directly.

```sh
cd "$HOME/Library/Application Support/InnoSage Disk Watch"
python3 -B disk_watch.py guardian status
python3 -B disk_watch.py guardian enable --trial-days 7 --reserve-percent 20
python3 -B disk_watch.py guardian status
python3 -B disk_watch.py history --days 1
```

Expect a registered agent and a fresh sample within a minute. If missing,
check `launchctl print "gui/$(id -u)/co.innosage.labs.mac-guardian"`.
A notification request cannot confirm that macOS displayed a banner.
For continuous monitoring omit `--trial-days`. To stop early run
`python3 -B disk_watch.py guardian disable`. To change limits disable and
enable with the new settings. This user agent runs independently of the
existing daily or disk-only schedule. It needs no administrator access.
It samples on load and roughly every 15 minutes while logged in and awake.
Sleep, logout and scheduling delays can leave gaps. At the first check
after trial expiry it writes `guardian-trial.md` and unregisters itself.
An ordinary install or update preserves existing schedules.

| Option | Warning and critical defaults |
| --- | --- |
| `--free` | 15% and 7.5% of capacity remaining. Supply GB or use `--reserve-percent` with critical at half the reserve. |
| `--loss` | 2% and 4% lost within about an hour, capped at 20 and 40 GB |
| `--swap` | 20% and 50% of RAM, capped at 20 and 50 GB |
| `--events` | File event daemon RSS at 3% and 10% of RAM, capped at 3 and 10 GB |
| `--cpu` | 85% and 95% busy |
| `--backup-hours` | 48 and 168 hours since an observable Time Machine backup |

Pass pairs in warning then critical order, for example `--free 150 75 --swap 20 50`.
Space and memory pairs use decimal GB. CPU, swap and daemon warnings
require three spaced readings. Pressure and rapid loss can alert on the
next sample. A category repeats after 24 hours or earlier on escalation.
Time Machine checks do not request a mount. Missing access or an offline
destination can leave age unknown. Verify independent backup coverage.

## 10. Show health history

Try `python3 -B disk_watch.py history --days 7` for the past week.
Guardian updates a rolling 24-hour summary in `guardian-daily.md`.
Local `guardian-history.json` holds up to 30 days or 3,000 observations,
trimmed when sampling. Reports remain after disabling. Only aggregate
metrics and broad process categories enter history. No cloud upload.
Compare free space and swap allocation changes within the same interval.
Other activity and shared files prevent exact attribution.

Option 8 records up to 10,000 successful releases over 30 days in
`.releases.json` under its private scratch root, trimmed on release.
A bounded size check can return unknown. Other wrappers do not contribute
release totals. A busy AVD or an inconclusive open-file check retains the
job for review. Always stop emulators before releasing the last lease.

## 11. Prepare a maintenance window

Run `python3 -B disk_watch.py maintenance`. It checks live process categories,
scratch leases and backup status. Inspect any blockers before scheduling
downtime. Idle services can trigger a warning and remote or detached jobs
can be missed. Confirm owners, unsaved work, remote users and service
recovery steps independently. The command cannot authorize a restart and
never stops workloads.

## Start with a quick review

You need macOS, Python 3.9 or newer, and the macOS Mole CLI with JSON support
for `analyze` and `status`. Xcode enables the simulator inventory and Git
enables object accounting. The check reports unavailable readings
individually. It uses the logged-in account and needs no administrator access.

From this directory:

```sh
python3 disk_watch.py help
python3 disk_watch.py quick
python3 disk_watch.py quick --target 50
python3 disk_watch.py quick --more 10 --offline
python3 disk_watch.py monitor preview
```

Ask an agent with the installed skill for the **user manual**.

| Option | What it does |
| --- | --- |
| **Free space quickly** | Checks Homebrew's estimate and shortlists up to three items to review in a shared 20-second budget. |
| **What's taking up space?** | Shows disk capacity, Trash, older iOS simulator runtimes and ranked folders. |
| **What's been unused for a long time?** | Ranks older installers and apps by evidence and size. |
| **Update is-clean-my-mac** | Updates the installed skill and runtime. |
| **Monitor disk space** | Shows status or a sample alert and offers optional 15-minute checks. |

“Leave 50 GB free” sets an absolute target. “Free another 10 GB” adds 10 GB
to the opening reading once. Use decimal GB. A satisfied goal stops before
the scan. Otherwise the first answer includes Trash and older iOS runtimes,
even when empty, partial or unknown. Finder can verify the aggregate in the
foreground. A Finder total can include other volumes. Quick keeps small
items below 250 MB in details unless a native estimate covers a smaller gap.

For an offline build use `--offline`. Exclude an output tree with
`--protect PATH` (repeatable). Give the actual output path, since a project
can place its build files elsewhere. These filters keep installers and
downloads out of the shortlist. Check the project before approving anything.

Use `quick --timeout 40` for a longer pass (1–60 seconds). The report separates
these kinds of evidence.

- **Homebrew estimate.** `brew cleanup --dry-run` previews old downloads and
  versions. Check whether you still need a version for rollback or offline use.
- **Measured items.** The shortlist ranks by size. It checks older installers and local Xcode
  `DerivedData/*/Build` or Gradle `~/.gradle/caches/build-cache-1` output.
  Build folders must exceed 100 MB with no writes anywhere inside for at
  least 14 days. A successful open-file check is required. Rebuilding takes time.
- **Optional runtime review.** Older iOS runtimes require a newer ready
  version, an explicit zero device count for this account and recorded last use
  at least 90 days ago. Check other users, test targets and re-download access.

Keep measured sizes separate from reclaimable estimates. Before any removal,
review a fresh preview from the owning tool, verify the exact scope is idle,
and confirm project and rollback needs. Obtain approval for that scope.
Record `measure before --batch NAME` and `measure after --batch NAME` around
the separate action, then `measure follow-up --batch NAME --wait 10` to
check the actual change in available space.

For a multi-step goal, copy the fixed `--goal VALUE` from Quick into each
subsequent `quick --goal VALUE` or `measure before --batch NAME --goal VALUE`.
The value carries the startup device, opening time, original available bytes
and absolute target. Before each action a new capacity reading must succeed.
A change of device or a met goal prevents opening a new batch. After and
follow-up report the remaining gap from that same target. They measure
whole-volume change, which may include unrelated activity. Always verify
the selected object as well. Neither a goal nor a receipt removes anything.

## What's taking up space?

```sh
python3 disk_watch.py usage
python3 disk_watch.py usage --timeout 180 --limit 24
python3 disk_watch.py usage "$HOME/Library" --timeout 180
```

A direct question such as “what's taking up space?” runs the
usage report immediately and saves `latest-usage.md` in Application Support.
It starts with macOS's startup disk capacity, used and available space.
**Review first** always shows Trash and older iOS simulator runtimes above
the folder ranking, even with `--limit 1`. The sizes are already part of
disk usage. Neither check removes data.

- Trash uses the home folder scan. An incomplete reading is a lower bound.
  If macOS blocks the scan, the CLI shows an unknown size. An agent with
  Mac UI access checks Finder's Get Info or macOS Storage in the same reply.
  Finder can include other volumes.
- The runtime inventory uses the same eligibility checks as `quick`.
  A runtime image can remain installed even when simulator device data is
  empty. Missing inventory and an inventory with no matches are distinct.

One table ranks the largest measured locations, explains common folders,
and includes other APFS storage and space the scan could not attribute.
Usage defaults to a shared 60-second scan budget. The native overview stays on
the startup Data volume while Mole checks simulator data and Docker Desktop.
Ask for a larger timeout or use `usage --timeout 180` for a deeper pass. Partial readings
and coverage estimates are labeled. [Apple's APFS storage guide](https://support.apple.com/guide/mac-help/sysp560a2952/mac)

## Find cleanup candidates

Ask **“What's been unused for a long time?”** for a shortlist. For a chronological
view, ask **“Show oldest use first.”** Run either command from this directory:

```sh
python3 disk_watch.py candidates --ranked
python3 disk_watch.py candidates
```

Both views use **Last activity | Candidate | Size | Evidence | How to free
it**. A shared 60-second pass checks large rebuildable caches with old
directory writes using Mole, old installer files in Downloads, large apps with a recorded last-use
date, and reclaimable Docker Desktop build cache when available. It skips
paths with observed open files and uses recent startup Usage capacity as
context when available. Dates from Spotlight appear first, followed by
filesystem writes and unknown dates. A missing date or an old write alone
cannot tell you whether something is still needed.

In the ranked view, review installers first, then apps. An installer can be
checked independently of its installed app. An app needs an uninstall
preview and a separate review of its data. Within each group, larger items
come first, with older recorded use breaking ties. The shortlist requires
a complete measurement, a successful open-file check, and both recorded use
and modification outside the recent window. Installers start at 100 MB and
30 days, apps at 500 MB and 90 days. There can be fewer than three results.

For example, a 1.4 GB installer last opened six months ago and rewritten
yesterday stays off the priority list. A cache can contain a recent build
even if its parent directory has an old timestamp. Check the owning project
and the cost of rebuilding or downloading dependencies before acting.
Review uncertain entries under **Needs verification**. A move to Trash is
recoverable until emptied and can leave available disk space unchanged.

For a deeper look, name one folder, app, or simulator. The agent uses the
Mole skill for focused analysis and a preview where supported. File, folder,
and app sizes describe what's present. Reclaimable estimates are labeled.
The shortlist avoids personal documents, project trees, Git databases,
Docker volumes, and Trash. Exact removal requires separate approval.

## Monitor available space

Ask “Preview a disk alert” to try a synthetic example without changing
settings. From the example directory, try these read-only commands.

```sh
python3 -B disk_watch.py monitor status
python3 -B disk_watch.py monitor preview --scenario rapid
python3 -B disk_watch.py monitor preview --scenario recovered
```

To opt in, ask “Monitor my disk every 15 minutes with a 50 GB reserve and
alert me below 40 GB.” The installer accepts `--monitor` in place of
`--schedule`. Optional `--reserve-gb 50 --urgent-gb 40` take whole GB with
the urgent level lower than the reserve. Review the plan before applying.
Switching modes replaces the prior scheduled job. Plain updates keep it.

| Signal | Default behavior |
| --- | --- |
| Normal | Sample only startup free bytes on load and every 15 minutes while logged in and awake. |
| Below reserve | Warn on two comparable readings below 50 GB. |
| Rapid decline | Warn after a fall of at least 10 GB within an hour if below 60 GB. |
| Urgent | Escalate once below 40 GB, even during an ordinary snooze. |
| Recovery | Rearm after two comparable readings at least 5 GB above reserve without a new sharp fall. |

The monitor keeps a small, separate local sample buffer. Missed intervals,
device changes and failed readings reset comparisons. A new warning triggers
a bounded review of local build output and available simulator inventory.
Urgent warnings go out before the review. No Finder, Downloads or Trash
access in the background monitor. Notifications use only categories and
amounts. macOS notification settings and Focus affect banner visibility.

Ask “Review disk alert” to recheck available space and see current options.
The monitor stores `monitor.json` and `monitor-alert.md` in
`~/Library/Application Support/InnoSage Disk Watch`. Use the installed
script with `monitor pause` to skip samples and warnings, `monitor snooze` to
mute ordinary warnings for 24 hours, or `monitor resume` to resume and
clear snooze. The scheduled job never removes files.

## Schedule it

To enable daily checks yourself, run from the example checkout in your
logged-in macOS account.

```sh
python3 -B disk_watch.py install --schedule --plan
python3 -B disk_watch.py install --schedule
launchctl print "gui/$(id -u)/co.innosage.labs.disk-watch"
```

Omit `--schedule` for on-demand setup or to keep an existing schedule
as configured. A new daily job runs at 09:00 local time by default. Use
`install --schedule --hour 14` for 14:00. A check missed during sleep runs
on wake if the agent is still loaded. The check requires a logged-in user
session. System settings and Focus determine banner visibility.
[Apple's scheduling documentation](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/ScheduledJobs.html)

| Alert | Trigger |
| --- | --- |
| Warning | Less than 100 GB free |
| Urgent | Less than 40 GB free |
| Growth warning | A watched folder grew by at least 10 GB against a comparable sample from 6–8 days ago |
| Measurement warning | A tracked measurement or review check was incomplete |

The scheduler requests at most one notification per severity per local day.
It keeps up to 45 days and 180 samples of local history. Older Mole versions
may omit scan completeness. Measurements marked partial or unavailable are
excluded from growth comparisons, and upgrading Mole starts a new baseline.

To stop scheduled checks, unload this specific job and move its plist out of
`~/Library/LaunchAgents` in Finder. Existing reports stay available.

```sh
launchctl bootout "gui/$(id -u)/co.innosage.labs.disk-watch"
```

### If daily checks raise an alert

Below 40 GB free, the daily check runs a read-only urgent triage with a
shared one-minute budget. It includes Quick review, Trash and runtime
coverage, marking foreground-only probes explicitly. It checks Xcode simulator data and live
inventory, then checks `~/gitlab-ci-shared`, `~/.git`, and reclaimable Docker
build cache. The report ranks measured candidates and labels partial,
unavailable, and timed-out probes. It goes to the same local report files.

To preview the same triage at any free-space level, ask the installed skill
“Preview urgent disk triage,” or run:

```sh
python3 "$HOME/Library/Application Support/InnoSage Disk Watch/disk_watch.py" triage --timeout 60
```

Review the report before approving any particular removal. The Docker
reclaimable estimate and folder sizes measure different things.

Open `latest-alert.md` in the same Application Support directory, or ask an
agent with the installed wrapper skill to review the latest Disk Watch
alert. Compare its timestamp with `latest.md`.

Run `python3 disk_watch.py check` to refresh the local report in `latest.md`.
A large simulator directory can take several minutes to scan.

- **Simulators** lists the biggest shut-down devices that match both Mole and
  Xcode inventory data. If the entire set is disposable, a full device reset
  is a reasonable option after active tests finish. A mixed fleet calls for
  selecting specific devices. Deletion removes saved app and test state,
  and folder sizes can differ from physical space recovered.
  [Apple's simulator management guide](https://developer.apple.com/documentation/Xcode/managing-your-simulated-and-physical-devices-in-device-hub)
- **Home Git** shows loose objects, packed objects, and files Git classifies
  as garbage. Verify the worktree root is home and check refs, the index,
  linked worktrees and active writes. If the owner confirms the repository
  is abandoned and its recovery needs are settled, consider removing the
  entire home Git directory. A large Git directory can contain history and
  recovery data. [Git object accounting](https://git-scm.com/docs/git-count-objects)

Use the wrapper to review those options. Run any reset as a separate,
explicitly authorized cleanup and verify the resulting device count,
home Git path and free space afterward.

## Example output

The following numbers are synthetic.

```text
Urgent
- 28.0 GB free
- Simulator devices grew 14.0 GB in about a week

Simulator review
- 9.2 GB · Example test device (iOS runtime) · confirm who uses it

Home Git review
- 4.6 GB loose, 1.2 GB packed, 0.9 GB classified as garbage
```

## Verify with synthetic data

```sh
python3 -B -m unittest -v
```

The tests cover fixed goals, monitor alerts and recovery, quick reviews, daily thresholds, weekly comparison, simulator
filtering, Git object accounting, cleanup previews, before/after receipts, and the
installer's fresh setup and update paths using synthetic inputs. The
example reads metadata and sizes locally and includes no telemetry. Only explicitly wrapped jobs release their own scratch.
