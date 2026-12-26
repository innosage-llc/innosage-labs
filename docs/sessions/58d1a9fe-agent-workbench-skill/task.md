# Agent Workbench skill entry

- [x] Reproduce an install that copies only instructions and leaves the launcher behind.
- [x] Bundle the browser and native launcher with the skill and keep the development launcher.
- [x] Bind to the calling primary CLI thread on a shared daemon. Require a separate choice for a fresh dedicated chat.
- [x] Extend the [offline promises](../../../examples/agent-workbench/promises/registry.json) with installed-copy, identity, consent and shutdown cases.

[Install and verify](../../../examples/agent-workbench/README.md)

## Raw installation guide

- [x] Follow Photo Curator’s one-sentence prompt and agent guide pattern. Publish [llm.txt](../../../examples/agent-workbench/llm.txt) and the same instructions under the plural spelling.
- [x] Keep installation separate from opening a chat. Bind the built-in installer to the guide revision and check all packaged files without changing existing installations.
- [x] Reproduce the old prompts and missing guide, then add AW-09 for source selection, prompt and package integrity. Keep AW-01 through AW-08 in the same offline suite.
- [ ] Verify the published guide, installed skill and original chat in an isolated CLI, and record hosted CI evidence on the pull request.
