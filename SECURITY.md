# Security and privacy

Cross-Agent is an independent, unofficial project. Use a dedicated test directory. A desktop agent may use its own tools and permissions. Directory selection and MCP routing do not enforce an OS sandbox. Prompts and selected files may reach the provider under your desktop account and can consume credits.

The WorkBuddy extension uses a per-installation signing key and a local inbox. A process running as the same Windows user may access those files. Never share the key, the inbox, the session data or your desktop profile. The extension page loads the WorkBuddy guest SDK. The adapter does not start a network listener.

The Raccoon adapter checks exact client and engine hashes, loads modules from the installed client, and writes native history. Back up the desktop profile before opting in. Stop if compatibility checks fail. Never relax a hash check to force an upgrade. Removing the bridge does not reverse changes to chats or project files.

Keep suspected security issues out of public issues. When the repository is hosted, use private vulnerability reporting if enabled. Until then, contact the maintainer privately with a redacted reproduction. No public disclosure channel is configured in this local preview.

## Existing workspaces

Do not disclose workspace credentials or session data. Keep workspace configuration outside the repository. The optional connector never hosts a workspace or patches its UI. Machine credentials may be able to assert a sender identity. Verify local approvals separately. Never let untrusted discussions select executable paths or expand permissions. Avoid concurrent registration of the same name across hosts.
