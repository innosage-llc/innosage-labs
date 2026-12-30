# Source and dependency notices

The [example license](LICENSE) applies to the code, documentation, tests and prompts contributed here. The [Labs contribution policy](../../CONTRIBUTING.md#license) and [repository license](../../LICENSE) cover the source material authored in this repository. No other example or external component changes license.

## What came from v2.1

The reference is [Photo Curator v2.1 at 14d763e](https://github.com/innosage-llc/innosage-labs/tree/14d763ebf65c331037e5f9a27de91a148b657c73/examples/is-photo-curator-v2.1), MIT, copyright 2026 InnoSage LLC. [Baseline hashes](fixtures/baseline.json) pin the matching generator, transcript, source rubric and speech sample. Changing a pinned input requires rerunning both reviews and inspecting the differences.

- [Weekend generation](fixtures/weekend.py) calls the adjacent synthetic Sunny Park and Birthday generator. Its bundled greeting is a short synthetic eSpeak NG phrase as described by the [original maintainers](../is-photo-curator-v2.1/skill/is-photo-curator/references/features-and-tests.md). The generator supplies the Live Photo identifier, still, motion and sidecar. Temporary generated files stay outside source control. The desktop example and its branding are not distributed in the app.
- The [mobile reviewer](backend/review_support/SKILL.md) adapts the [skill](../is-photo-curator-v2.1/skill/is-photo-curator/SKILL.md), [curation-v3](../is-photo-curator-v2.1/skill/is-photo-curator/references/editorial-rubric.md), [photo comparison](../is-photo-curator-v2.1/skill/is-photo-curator/references/review.md) and [video review](../is-photo-curator-v2.1/skill/is-photo-curator/references/video-review.md) for scoped evidence. The desktop scanner, local file tools, cleanup and model account are excluded. Only the mobile service and the bundled instructions are needed on the host at runtime.
- [Offline replay](backend/replay.py) re-expresses judgments from the synthetic reference transcript. The test provider in [the SDK comparison](fixtures/codex_replay.py) exercises structured replies. Neither judges the quality of a user's pictures.

## Separately installed dependencies

Install the [pinned Python dependencies](backend/requirements.txt) from their original distributions. Preserve their notices, transitive notices and binary licenses if redistributing an environment or container.

| Dependency | License or terms |
| --- | --- |
| [OpenAI Codex SDK and bundled CLI](https://github.com/openai/codex) | Apache-2.0, see upstream third-party notices |
| [cbor2](https://github.com/agronholm/cbor2) | MIT |
| [cryptography](https://cryptography.io/) | Apache-2.0 OR BSD-3-Clause |
| [Pillow](https://github.com/python-pillow/Pillow) | MIT-CMU |
| [Pydantic](https://github.com/pydantic/pydantic) | MIT |
| [python-qrcode](https://github.com/lincolnloop/python-qrcode) | BSD-3-Clause |

Python, the Docker base image, FFmpeg/FFprobe, the browser and its automation software, Apple SDKs and Xcode come from their respective distributors. FFmpeg license terms depend on the installed build. The example includes no SDK signing identities, commercial hosting rights, account access or API usage credits.

## App Attest trust anchor

[apple_app_attest.pem](backend/apple_app_attest.pem) is Apple's public [App
Attestation Root CA certificate](https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem).
It contains only the public trust anchor, distributed by Apple for App Attest
verification. Its DER SHA-256 is pinned in the verifier. No Apple SDK, signer
or private key is included.
