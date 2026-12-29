# iOS distribution: App Store and mainland China customer beta

Decision (2026-12-15): publish InnoSage Recorder on selected App Store storefronts outside mainland China. Use invitation-only External TestFlight for limited, unpaid evaluation by mainland China business customers. Keep the existing App Store Connect record and Bundle ID `co.innosage.labs.airecorder`. This is a distribution decision, not approval to submit, publish, invite testers, or send customer audio to any service.

| Path | Who and why | What must be true first |
| --- | --- | --- |
| App Store | Public iPhone users in approved non-mainland-China storefronts | Exact signed release candidate and listing are verified; App Review approves; release owner approves going live. |
| External TestFlight | A small, opted-in mainland China business evaluation group | Exact beta artifact is eligible for external testing, required Beta App Review is complete, and the scoped journey works on a clean iPhone in mainland China. |
| Internal TestFlight | InnoSage team QA only | Keep internal and external groups separate. An Internal Only build cannot be shared with customers. |

The two paths can move independently. Never treat success in one as evidence for the other. Do not make the mainland beta a dependency of the public listing.

## A. Public App Store checklist

- [ ] In **Pricing and Availability → App Availability**, choose **Specific Countries or Regions**. Record the approved launch list, explicitly exclude **China mainland**, and leave automatic inclusion of future storefronts off. Verify the saved list before submission and verify the storefront result after release. This decision does not approve every non-mainland storefront.
- [ ] Use the existing iOS version draft. Record the signed version/build number, source commit and build configuration. Confirm App Store eligibility and the actual customer-visible features, permissions and transcription route on that artifact.
- [ ] Reuse the [listing materials (#175)](https://github.com/innosage-llc/innosage-labs/issues/175). Match all copy, real iPhone screenshots, App Privacy answers, support/privacy URLs, age rating, rights and review instructions to the candidate. Document audio consent, remote processing and retention/deletion accurately. Do not advertise internal-only features or promise offline transcription.
- [ ] On a clean physical iPhone, record and reopen audio offline. Verify intentional submission to the stated production route, saved transcript, and the promised export and deletion flows. Record what did not pass, including any outstanding live-service check. Keep the evidence in the [submission packet (#174)](https://github.com/innosage-llc/innosage-labs/issues/174).
- [ ] Present the packet, final storefronts, pricing and release mode for approval. Use manual release unless the release owner chooses otherwise. App Review submission and actual publication are separate actions.

## B. Mainland China customer beta checklist

- [ ] Name a pilot owner, evaluation objective, start/end dates, supported features, contact and a small initial cohort (suggestion: 2–3 opted-in testers). Explain the beta limits, recording consent and which data can be used. Do not charge for access to or use of the prerelease build.
- [ ] Choose a signed, customer-safe build under the existing app record. Verify both external eligibility and the app's actual contents. A build profile name or removal of the Internal Only flag does not prove the build has safe routes, permissions or no internal settings. No staff access, internal endpoints, privileged features or credentials for customers.
- [ ] In **TestFlight → External Testing**, create a dedicated group, add the chosen build, complete test information and submit it for Beta App Review as required. Keep operator access separate. Do not use a public link. Invite only approved addresses by email after the gates below pass.
- [ ] First use one authorized external test account on a clean iPhone in mainland China, with synthetic audio only. Verify invitation → install from TestFlight → record → offline playback after relaunch. If the beta promises transcription, verify the disclosed, authorized route works from that device, then export and reopen M4A and SRT outside Recorder and spot-check that the timestamps land on the right speech. A successful installation does not prove the service works.
- [ ] Before using any real customer recording, confirm the applicable mainland obligations and the actual capture/transcription data flow: recipient/processing location, permissions, any cross-border transfer, retention and deletion. TestFlight is not an exemption from filing, privacy or provider requirements. If the remote path is unavailable or not cleared, do not send real customer audio; offer a verified record/play/export-only evaluation and say what is unavailable, or defer the beta.
- [ ] Record the selected build's displayed expiration date. Apple makes builds testable for up to 90 days; the clock is per build, not per invitation. If approved testing continues, qualify a replacement and add it to the existing group before expiry. Otherwise close the pilot, remove access and have testers export anything they need while the build still opens. Revisit supported production distribution separately if customers need ongoing use.

## Release receipt

Keep one entry per artifact and path in the release issue or approved private workspace: **owner · path · app version/build · commit · exact build configuration · storefront list or external group (no tester addresses) · tested device/region · evidence and failures · review state · beta expiry or publication date · go/no-go owner**. Do not put customer contacts, recordings, secrets, or unredacted evidence in the repo. Use “unverified” until a named check passes on the exact build.

Apple references: [App Store availability](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/manage-availability-for-your-app-on-the-app-store), [External TestFlight](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/), [TestFlight expiration](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/), [Developer Program License Agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/), and [mainland China App Store compliance](https://developer.apple.com/help/app-store-connect/manage-compliance-information/view-china-mainland-compliance-information).
