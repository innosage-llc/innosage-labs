# is-clean-my-mac

**See what’s taking up space on your Mac.** Rank folders by size, preview
cleanup candidates, and get optional daily alerts. Cleanup requires a separate
request and approval for the specific files or data involved.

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
the manual. A fresh setup is on demand. Updates keep the existing daily
schedule. Add “enable daily checks” to the prompt to request scheduling.
Setup does not launch a disk scan or cleanup.

### Upgrading from an earlier example

The original `is-clean-my-mac` prototype is retired. Its installer and
exact-cache deletion workflow are available in [Git history](https://github.com/innosage-llc/innosage-labs/tree/9392290ea356ec2773f5ac2f6d64eddedfe78446/examples/is-clean-my-mac).
Use the prompt above to choose the current tool. If the prototype skill is
still installed locally, choose `$mole-disk-watch` to use the current wrapper.

If you already have Mole Disk Watch, the prompt updates that installation in
place. The installed skill ID `mole-disk-watch`, report history, and existing
daily schedule carry over. The earlier Mole Disk Watch setup URL also works.

## Start with what's taking up space

You need macOS, Python 3.9 or newer, and the macOS Mole CLI with JSON support
for `analyze` and `status`. Xcode enables the simulator inventory and Git
enables object accounting. The check reports unavailable readings
individually. It uses the logged-in account and needs no administrator access.

From this directory:

```sh
python3 disk_watch.py help
python3 disk_watch.py usage
python3 disk_watch.py usage "$HOME/Library" --limit 8
```

Ask an agent with the installed skill for the **user manual** to see the same
first-use menu. A direct question such as “what's taking up space?” runs the
size ranking immediately. It writes `latest-usage.md` in Application
Support. The overview uses Mole's selected locations, some of which may be
cached. Each row identifies the source and includes a timestamp for
scheduled or focused readings. The overview tries up to two short focused
scans, prioritizing named cleanup targets and then Docker or simulator data.
The optional folder runs a focused scan. Nested folder sizes are included
in their parent sizes and can differ from what deletion frees.

Run `python3 disk_watch.py check` to refresh the monitored alert. The check
prints a Markdown report and saves it as
`~/Library/Application Support/InnoSage Disk Watch/latest.md`. It updates
only its own local files. The scheduled check uses the same measurements.
A large simulator directory can take several minutes to scan.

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

## Review an alert

Open `latest-alert.md` in the same Application Support directory, or ask an
agent with the installed wrapper skill to review the latest Disk Watch
alert. Compare its timestamp with `latest.md`.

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

## Preview more cleanup

Run `python3 disk_watch.py review` on demand, using the repository copy or
the installed script in Application Support. It writes `cleanup-review.md`
and private Mole preview logs in the same directory. If Docker Desktop is
running, it reads build-cache totals from its local Unix socket. It
puts candidates with estimated savings first, then orders comparable
entries by rebuild cost and impact. It recommends reviewing older unused
build cache before broad caches. The report calls out Docker volumes, active
worktrees, Trash, and offline development caches for protection.
[Docker disk usage documentation](https://docs.docker.com/reference/cli/docker/system/df/)

Mole's `clean` and `purge` commands run in dry-run mode for up to 60 seconds
each. Use `review --timeout 120` for larger scans. The report labels
incomplete previews and publishes a total only when it recognizes a
completed summary. Review the exact candidates locally before deciding
on a removal batch. The daily job continues to use `check`.

## Measure a cleanup batch

For an explicitly authorized cleanup, use the same batch label immediately
before and after the action. This example uses a synthetic label:

```sh
python3 disk_watch.py measure before --batch example-batch --path "$HOME/example-build-cache"
python3 disk_watch.py measure after --batch example-batch
python3 disk_watch.py measure follow-up --batch example-batch --wait 10
```

Use repeatable `--path` options with the affected folder paths from the
ranking. The next overview replaces those rows if a fresh scan succeeds
and flags overlapping stale estimates that still need review. The initial
command also accepts optional `--estimated-bytes` and `--folder-bytes`.
The private `cleanup-batches.json` receipt records estimates separately
from both the immediate and later filesystem differences. Follow-up
checks apply to the latest completed batch before another batch starts.
Only one baseline can be pending. Use `measure cancel --batch NAME` when
an action is abandoned. Background disk activity can affect the delta.
These commands measure and write receipts only.

To stop scheduled checks, unload this specific job and move its plist out of
`~/Library/LaunchAgents` in Finder. Existing reports stay available.

```sh
launchctl bootout "gui/$(id -u)/co.innosage.labs.disk-watch"
```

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

The tests cover alert thresholds, weekly comparison, simulator filtering,
Git object accounting, cleanup previews, before/after receipts, and the
installer's fresh setup and update paths using synthetic inputs. The
example reads metadata and sizes locally and includes no telemetry or
cleanup execution.
