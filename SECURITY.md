# Security and privacy

Cross-Agent is an independent, unofficial project. Use a dedicated test directory. A desktop agent may use its own tools and permissions. Directory selection and MCP routing do not enforce an OS sandbox. Prompts and selected files may reach the provider under your desktop account and can consume credits.

The WorkBuddy extension uses a per-installation signing key and a local inbox. A process running as the same Windows user may access those files. Never share the key, the inbox, the session data or your desktop profile. The extension page loads the WorkBuddy guest SDK. The adapter does not start a network listener.

The Raccoon adapter checks exact client and engine hashes, loads modules from the installed client, and writes native history. Back up the desktop profile before opting in. Stop if compatibility checks fail. Never relax a hash check to force an upgrade. Removing the bridge does not reverse changes to chats or project files.

Keep suspected security issues out of public issues. When the repository is hosted, use private vulnerability reporting if enabled. Until then, contact the maintainer privately with a redacted reproduction. No public disclosure channel is configured in this local preview.

## Local workspace

The optional chat launcher builds a pinned OpenAgents source archive with a
verified digest and locked frontend and Windows Python dependencies. Its local
frontend changes cover a single operator, tab-scoped login, avatar rendering and
navigation. See the upstream LICENSE, connector metadata and change notice in
the installed engine. No preconfigured workspace, account or model credentials
are distributed.

The workspace listens on IPv4 loopback. Use it only on a trusted single-user
computer. Anyone who obtains its machine credential can act as that workspace.
Do not forward the port, share the login page or publish the chat-data folder.
The browser receives a short-lived single-use launch URL. Its workspace token
stays in session storage. Local processes with your account can read the files.

Explicit mentions can trigger paid inference and post answers back into the
thread. Closing the browser does not stop the listener. Use Chat-Stop.cmd.
Uninstall retains the private workspace and credentials under the current
profile's AppData/Local/Cross-Agent/chat-data. Protect and back up this folder.
