# First field trial

Start with a corridor people already travel. Pick ten distinct crossings and assign each a short, non-sensitive name. Avoid homes, private roads, sensitive facilities, addresses and names of individuals. Complete local rights and privacy review before collecting real observations. Give the group a private contact for corrections, lost access and removal requests. Invite at least two trusted reviewers so neither must approve their own visit.

## For a contributor

Before enrollment, [try the downloadable crossing or prepare a private bookmark](FIRST-DRIVE.md). To find a useful revisit, open the places list and filter **What could my recording add?**. Choose a place you can actually identify from footage you already have. The sample atlas and live pilot stay separate.

1. **Join once.** Use the private code from a reviewer, choose an alias and store the access key. Use **Sign in** with that key on subsequent devices. Never send it to a reviewer.
2. **After the trip**, open **Add drive**. Select one stitched panorama or up to four co-starting clips from the same recording. Keep the same set of files for later visits on that drive. Load a local bookmark for this clip set or scrub to where you can judge the feature. If you cannot see enough to judge, choose *Uncertain*.
3. **Save privately** with *Place later* if the location is missing. You can safely close the tab once your visit appears under **My drives**. The service stores your structured record. Retain your originals separately.
4. **Enrich later.** Open **My drives → Edit / add GPS**. You only need to reselect the original clips to change the moment or add another moment. A location can come from an existing place, a GPS track or manual coordinates. A GPS fix locates the camera. Confirm the target crossing separately.
5. **Preview and submit.** Use an existing place when you can identify it. A new label or coordinates can create a separate place. Check dates, direction and coarse coordinates. Only agree if you have the rights to share the record and abstract profile. Existing private versions stay in your own history.
6. **After approval**, copy the place link for another member. They can choose **Revisit this place** using a different recording. Compare the two dates and download the illustrated postcard or the attributed JSON. The globe distinguishes different place IDs, even at identical rounded coordinates. Repeated taps cycle coincident markers.
7. **Optionally offer a 3D view.** Use the [ten-second workflow](MODEL.md). Confirm the camera set and moment. After separate approval choose **Explore 3D** in the visit or **Compare**. The grids use independent coordinates. Never use one to measure a change in another.
8. **Correct or withdraw.** A returned visit includes a reason. Fix it and submit again. Every approval applies to one revision. Withdraw removes the visit and all its versions from active storage. Delete an empty drive separately to erase the duplicate fingerprint. Prior exports are outside this control.

### Simulated neighbors

If the location is unknown, choose **Use simulated route** to offer one observation from the drive for independent review. **Place later** remains private. Members open [Neighbor drives](https://road-atlas-pilot.innosage-draft.workers.dev/#routes) to switch between illustrated reports. Pairing prefers a second contributor when available. The labels identify examples. Direction, distances, links and progress on these two lines have no geographic meaning.

Saving GPS anywhere on a drive removes pending and published simulations on that drive and deletes any attached coarse grid immediately, including on a private save. A manual placement or a return to **Place later** removes the simulation for that observation. The editor warns before removal. A new location needs its own approval to appear on the globe. Reopen the viewer to refresh another member’s changes. Never use the pairing as evidence of a revisit or a training label.

### Attaching GPS

Use WGS84 decimal degrees. CSV needs a header with `t,lat,lon` in elapsed video seconds. JSON accepts an array of objects with those keys or an object containing `points`. Absolute CSV or JSON timestamps use `time`, `utc` or `timestamp` instead of `t`. GPX accepts standard timed track points in track segments. Give absolute timestamps and the video start an explicit zone, for example `2025-04-02T08:00:00+08:00`. A correction of +0.5 moves fixes half a second later on the video timeline. Never infer the zone from a file name.

Supply 2–50,000 increasing fixes in a file up to 8 MiB. There is no extrapolation. The parser rejects implausible movement over 80 m/s and explicit simulation markers. The player and editor show the last measured fix and its time within a continuous segment. They never interpolate a position. Segment breaks, gaps over ten seconds and times outside coverage have no marker. The shared editor rounds the chosen fix to 0.01° before saving. These checks cannot authenticate GPS. Only the proposed coarse point and its source are persisted. Keep the original file and timing instructions if you need to align another moment.

## For a reviewer

Review simulated reports independently of the map. Return the report if it suggests a known location or discloses sensitive information.

Examine each new pin for sensitive names, duplicates, approach, condition, date and nearby alternatives. Ask the driver privately if uncertain. Return a duplicate for explicit placement on the existing feature. Never merge on distance alone. The reviewer sees structured claims and a profile, without the source video. Approval means the record meets the pilot's sharing criteria. A pair of disagreeing reports may reflect different lighting, cameras or judgement.

Under **Review**, track the number of crossings with two distinct contributors, median calendar days to the first independent revisit, conflicts on the same day, and aliases with multiple capture days. Numbers refer to approved records currently visible. Scope the pilot to the agreed ten crossings or reconcile the list manually. The return count measures capture days, without inferring when anyone uploaded or how often they opened the app.

Aim for **eight of ten crossings** with two independently reviewed contributors each. Inspect every proposed merge with a nearby negative example. Document corrections and false matches in aggregate. Exercise a withdrawal and re-export. Ask volunteers whether the result was worth returning for. Review the evidence before widening enrollment or considering separately consented redacted imagery or offline research.
