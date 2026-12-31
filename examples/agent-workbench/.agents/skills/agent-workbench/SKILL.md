---
name: agent-workbench
description: Open, reconnect or stop Agent Workbench for this native Codex CLI conversation. Use when explicitly asked for this local browser companion or its Make checklist action.
---

# Agent Workbench

Use the absolute path of **this** SKILL.md to locate its sibling `scripts/open.mjs`.
Run it with Node.js 22+ from the caller's unchanged working directory. Quote the
absolute path. Never search the workspace for an entry point or use a different
copy. No package installation or configuration changes are needed.
An installation or verification request alone never authorizes opening a
browser or starting a conversation.

1. For `$agent-workbench`, run `node "<absolute skill directory>/scripts/open.mjs"` once.
   Request the normal one-time command approval outside the sandbox when needed
   for the Codex Unix socket, loopback listener and desktop browser. Respect denials.
   Wait for completion, including across tool yields. Do not background this command.
2. On **Workbench connected**, report the thread suffix from the receipt. End this
   turn so the browser can show **Connected**. Users may then send from either
   surface, one at a time. Keep approvals and interruption in the terminal.
3. To reconnect, repeat step 1 in the same chat. To stop on request, use the same
   command with `--stop`. For a dedicated session, tell the user to quit that CLI
   with `/quit`. For package verification only, use `--check`.

If the command fails, give its short error. Fix missing prerequisites with the
user before retrying. Do not infer a thread, read transcripts, print environment
variables or pairing URLs, change permissions or manage the Codex daemon.

If the native chat has no accessible shared daemon (for example, `--no-daemon`),
offer a choice and wait. “I can't connect this chat. Open a **new**, empty native
Codex terminal and browser together in this folder? Only those two will sync.”
Only after explicit consent run the same installed command with `--new` once.
Ask the user to review any trust prompt in the new terminal. Wait for the
receipt. Clearly identify the new chat and its empty history. If this fails,
report it and stop. Never silently switch chats or transfer messages.
