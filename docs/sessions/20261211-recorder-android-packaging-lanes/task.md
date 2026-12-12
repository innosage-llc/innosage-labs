# Recorder Android build identity

Separate Staging PR/main verification packages by branch without changing the
store identity or the existing release signing flow.

- Build Android Debug APKs with embedded JS for the exact named commit.
- Reject dirty sources, unapproved release refs, production overrides in test packages,
  incorrect signatures, downgrades and different promotion artifacts.
- Keep store publication and the temporary camera verification build out of scope.

See the [user workflow](../../../examples/ai-recorder/docs/android-packaging.md).

## Update after the camera merge

Keep the camera and packaging tests together. Support in-place debug updates
per branch and an independent main install. Preserve the store identity and
only accept release builds on the dedicated release branch at an approved
main commit. Keep the legacy camera preview and its private Library intact.

The packaging CLI derives the update ID from the attached branch. Main uses
its existing opt-in Staging camera with the stable main package. Check release
provenance at planning, invocation and local Android store configuration.

The startup and save-interruption test harnesses previously requested Android
Release variants on test sources. Use embedded Debug with separate QA IDs.
Keep the legacy camera package name and switch only its packaging to Debug.
Check update continuity with synthetic private Library items and compatible
signers. Keep genuine main results separate from integration fixtures.
