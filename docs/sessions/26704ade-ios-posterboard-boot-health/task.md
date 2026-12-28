# Disposable iOS simulator verification

- Guard Recorder and Photo Curator Mobile against early PosterBoard crashes.
- Keep device ownership inside the gate. Share compatible steps and preserve fresh installs, model coverage and independent jobs.
- Exercise the local checks without personal media or a live service.

The standard gates already use one device per configuration. Repeated Recorder cold launches can now use a single diagnostic instead of separate invocations. Recovery is limited to one pre-install replacement. See the [Recorder guide](../../../scripts/recorder-gate/README.md) and [Weekend guide](../../../examples/photo-curator-mobile/ios/README.md).

The offline gate suite and six simulator fixtures passed. Native results and outstanding review belong on the PR. No release is part of this change.
