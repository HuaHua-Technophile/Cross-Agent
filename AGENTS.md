# Cross-Agent maintainer workflow

For a local change authorized for this repository, finish validation, commit the task-specific files and push to the intended GitHub branch in the same task. A local commit alone is incomplete. Honor any explicit local-only or branch-specific instruction. Fork contributors should use their own authorized remote.

1. Confirm repository, branch and diff. Never copy a private deployment wholesale. Exclude credentials, machine-specific paths, account data, model transcripts, desktop binaries and unrelated edits.
2. Run `pnpm test`, stage only the intended paths, run `git diff --cached --check` and `node scripts/privacy.cjs`. Run `pnpm run test:desktop` when the matching client is available. Do not issue live prompts in CI.
3. Integrate concurrent remote work and retest. Never force-push. Push the reviewed commit, verify remote and local commit IDs match, and check the Windows build for that exact commit.
4. Report the branch, commit and build result. If blocked, identify precisely what is still local. For an npm or GitHub release request, push a stable vMAJOR.MINOR.PATCH tag. GitHub Actions automatically tests, builds and verifies the packages, publishes the GitHub Release, then publishes the CLI, Raccoon, WorkBuddy and Orca to npm. Verify both destinations without asking for separate approval. Successful branch pushes and pull requests publish clearly labeled automatic prereleases without changing Latest.
