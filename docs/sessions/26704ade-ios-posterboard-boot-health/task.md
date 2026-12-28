# Disposable iOS simulator verification

- Guard Recorder and Photo Curator Mobile against early PosterBoard crashes.
- Keep device ownership inside the gate. Share compatible steps and preserve fresh installs, model coverage and independent jobs.
- Exercise the local checks without personal media or a live service.

The standard gates already use one device per configuration. Repeated Recorder cold launches can now use a single diagnostic instead of separate invocations. Recovery is limited to one pre-install replacement. See the [Recorder guide](../../../scripts/recorder-gate/README.md) and [Weekend guide](../../../examples/photo-curator-mobile/ios/README.md).

The offline gate suite and six simulator fixtures passed. Native results and outstanding review belong on the PR. No release is part of this change.

Review reproduced a missing Recorder route for iOS tooling-only changes. The shared impact decision now selects the normal Android, iOS and Web startup gates for iOS runtime drivers and the shared probe. The new test exercises individual driver changes, a mixed diff, unrelated controls and refusal to merge with a missing iOS receipt. All 76 gate tests passed locally.

Further review covered the entire two-size job, including failed bootstatus, a late report in the final suite, unverified shutdown and concurrent primary/cleanup failures. One exclusive replacement marker spans all processes in the managed lease. Local fixtures passed 77 Recorder gate and 14 Weekend checks. Native results are tracked separately from these synthetic faults.

The first native Recorder diagnostic stopped on a missing dynamic React framework without retrying. The gate now builds the locked Expo modules and React Native core consistently and checks the built payload. The generic Simulator build avoids a dependency on a device awaiting admission. The platform fixture reproduced a failed destination during build before the fix. Delayed, missing, stale and foreign reports exercise the shared probe through both gates. All 77 Recorder and 17 Weekend checks passed locally.
