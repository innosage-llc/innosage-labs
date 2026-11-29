# Recorder Library Import

Refs https://github.com/innosage-llc/innosage-labs/issues/146

Dependency: this draft directly descends from build 18 (b4aca59089eeaf519220b80b39e1ceca3a4b9cb7), including Labs main 2ee517327b59e1a7393c97a8765a63f75e382563 and #140 at 62a2b0e09b47222329260cfba7d38610f02f67c5. The first increment extracts shared typed admission and outcomes with native bounded decode and separate picker/storage adapters. Original capture formats and service rollout rules retain their existing owners.

Pending platform evidence and independent review. Owner acceptance is separate for both devices.

The local startup gate now runs focused import observers on its existing Release artifacts. The initial shared-policy build passed Recorder tests and Chromium outcomes. Android exercised the real picker, rejection, failed save, retry and stable ID/bytes; its first playback observer missed the fleeting pause label on a three-second clip. The next observer checks the elapsed endpoint. Fixed generated Gradle output visibility after the gate's clean-tree check caught it. Final qualification is pending.

Independent source review on e948e01 found that a new Metro adapter could bypass the targeted gate, the Web observer's measured export digest was overwritten, and the forged fixture lacked a sample index. The next increment checks resolved adapter ownership and native registration, compares measured Web artifact identity, and exercises a second real-container fixture with damaged AAC payloads. Android version code 11 advances the verified build 18 reference APK (code 10). iOS build 19 follows internal build 18.

The shell adapter registration now includes the actual Android and Web RootShell. The Simulator observer re-resolves its data container after XCTest reinstallation. The generated Simulator test project scopes HTTP failure to Recorder's test launch, validates a loopback control and counts other HTTP attempts; its fixture cannot compile for a device. The real device archive uses the normal project. Engineering evidence must distinguish this application-transport isolation from radio-level disconnection. Toolbar icon work and owner verification remain open.

Independent review identified an installer-only bypass of focused evidence. Changes to the local Recorder gate or its integration entry now require all registered outcomes. A focused regression tests installer, platform, aggregate and pre-merge input changes independently.

Jim authorized direct Astra High implementation of the toolbar treatment for #146 only. Use a native SwiftUI icon-only button with a named SF Symbol, a native Web button with a decorative icon, and the existing Android Material action. Each renders the shared accessibility name and disabled state. Retain independent exact-candidate review and full runtime gates.

V6 adoption on draft #145. Independent review of 155cdfee identified the iOS spoken name, failed native promotion cleanup, module shadowing and Android network evidence. The restricted Sol High UI change binds the shared accessible name. The Release XCTest holds the first system picker presentation to inspect the real busy control. The Android test fixture observes React Native HTTP setup in the installed emulator app and the observer checks the default route. A native adapter regression injects a partial destination and reopens the Library. Production release remains gated on the exact three-platform run and independent review.

The shipping native adapter now promotes the staged file with a same-directory OS rename on every supported Android and iOS version. The Android observer injects an obstruction after the staged file exists, reopens cold, and verifies cleanup before retry. It verifies the emulator has no default network and installs a process-local, loopback-only proxy selector in the exact Release app, with HttpURLConnection and bundled OkHttp controls. The first instrumentation attempt could not attach to the optimized React Native builder and correctly failed. Custom Metro resolution must have an explicitly registered entry before qualifying.

Keep the existing iOS graph restriction on native modules by resolving the single media adapter lazily for both decode and promotion.

The late-failure fixture uses a writable sibling staging directory and a read-only empty Library on the dedicated emulator. Both staged writes must occur before the real OS promotion fails, cleanup must survive cold reopen, and retry must play the same original bytes. Each HTTP observation verifies the activity's PID. A distinct offline Settings verification with a deliberately invalid synthetic string exercises the installed Expo fetch path after the zero-attempt Library measurement; the selector directs every request to closed loopback and the emulator has no default network. The gate rejects inherited Metro overrides and resolver directories before bundling.

The exact Release compile caught the Android SDK spelling of POSIX removal. Use the public API-level-21 Os.remove for sidecar rollback when the second rename fails.

Independent review on 6078e34 exposed a first-operation-only fault. Android now publishes immutable file links without replacement. The emulator reserves just the final audio name, observes the visible label created and removed, and checks both directories on cold reopen. The control tap must hit its expected verification host before returning the offline error. Metro preflight checks enclosing workspace configs and Recorder package redirects.

4027270 review follow-up: the final Android rename now consumes the staging name and commits as the last operation. The mounted picker fault runs against read-only Library storage. A separate deterministic native collision calls the same production primitive against a reserved name and checks the label rollback. Each launch now also retains PID-scoped HTTP events. The gate checks generated Xcode environment files immediately before the Release build.
The Markdown Files gate retains its native cancel/save and exact-byte checks. It waits for the remote picker to mount on a cold Simulator after recordings showed the Save UI opening beyond the prior six-second deadline.

ff47de7 independent review confirmed Android publication, controls and the V6 artifact. The Release Simulator now checks the actual entry, Node, Expo CLI, bundling command and resolver overrides after the final Xcode environment source and before the React Native bundle invocation. A refresh failure after a committed import keeps a truthful saved message.

The real Android app sandbox rejected hard links on the API 35 emulator. Switched ID reservation to exclusive file creation followed by atomic renames in private storage. Both cold failure paths still use normal Android filesystem operations.
Updated the required generated-XCTest-project fixture to include the Expo build phase and its selected Node runtime. It now checks the bundle guard executes after environment loading and directly before the React Native invocation.

Build 19 surface follow-up (#139/#146). Release iPhone 17 Pro showed white shell bands above and below the #FFFBFE page on Record, Library and Settings in both system appearances. Android's exposed light/dark strips matched its semantic page color. Apply the shared background at the native scene boundary and sample the mounted Library's two gutters in the existing Release XCTest. Keep the present iOS light policy, native navigation, import behavior and Android/Web implementations.
