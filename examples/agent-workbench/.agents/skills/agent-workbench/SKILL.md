---
name: agent-workbench
description: Open or reconnect the local Agent Workbench browser for this running Codex conversation when the user asks to use Agent Workbench or share this terminal chat with its browser.
---

Run `node open.mjs` once from the Agent Workbench example directory. This asks the local launcher to open the browser and waits for a connection. If Codex asks for permission, leave that decision to the user.

On success, tell the user the workbench is connected and end this turn. They can now send messages from either surface. On failure, report the short error and stop. A standalone Codex session cannot attach later. Explain that `npm start` from this example opens a new native session for future use. Never start another agent, guess a thread, read logs, copy prior messages or print environment variables to connect.
