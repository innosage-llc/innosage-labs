# Mole Disk Watch

Xcode simulator devices can accumulate during routine development. A Git
database at the root of your home directory can grow quietly, too. This
example uses [Mole](https://github.com/tw93/Mole) to track both on macOS and
writes a review when either grows or the startup disk runs low.

## Try a check

You need macOS, Python 3.9 or newer, and the macOS Mole CLI with JSON support
for `analyze` and `status`. Xcode enables the simulator inventory and Git
enables object accounting. The check reports unavailable readings
individually. It uses the logged-in account and needs no administrator access.

From this directory:

```sh
python3 disk_watch.py check
```

The check prints a Markdown report and saves it as
`~/Library/Application Support/InnoSage Disk Watch/latest.md`. It updates
only its own local files. The scheduled check uses the same measurements.
A large simulator directory can take several minutes to scan.

## Schedule it

Run from your logged-in macOS account:

```sh
python3 disk_watch.py install
launchctl print "gui/$(id -u)/co.innosage.labs.disk-watch"
```

The installer copies the script to Application Support and installs a
per-user LaunchAgent and the `mole-disk-watch` skill in `~/.agents/skills`.
It checks once when loaded and daily at 09:00 local time. Use
`install --hour 14` for 14:00. A check missed during sleep runs on wake if the
agent is still loaded. The check requires a logged-in user session. As with
other macOS notifications, system settings and Focus determine banner
visibility. [Apple's scheduling documentation](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/ScheduledJobs.html)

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
and Git object accounting with synthetic inputs. The example reads
metadata and sizes locally and includes no telemetry, cleanup, or
external service integration.
