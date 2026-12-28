# Local release checklist

1. Review the Windows version matrix, run `pnpm test` and `pnpm run test:desktop` on a compatible host. Real model requests require separate approval.
2. Stage only reviewed files. Run `node scripts/privacy.cjs`. Check staged changes and the archive contents manually. Do not include runtime state, message IDs or signing material.
3. Run `pnpm run pack:local` to create nine local package tarballs. Test install and removal in a clean profile. Never assume that passing a fixture confirms a new vendor version.
4. Run `pnpm build` from a clean commit. Windows CI validates JavaScript, compiles Python in a temporary directory and packages nine npm tarballs, SHA-256 checksums and a commit manifest. Download the build from the [Actions run](https://github.com/HuaHua-Technophile/Cross-Agent/actions/workflows/checks.yml). Artifacts expire after 30 days.
5. Push a stable semantic version tag after reviewing the target commit. For example, `git tag -a v0.4.0 -m "Cross-Agent 0.4.0"` and `git push origin v0.4.0`. A local tag alone has no effect. Only a push of a tag matching vMAJOR.MINOR.PATCH publishes a non-prerelease GitHub Release. Each successful branch push and pull request build publishes an automatic GitHub prerelease. A manual build only produces a CI artifact.
6. The tag sets the version inside all nine packages. Stamping happens in a disposable checkout. Install the audited CLI tarball. It is assembled by scripts/pack.cjs from explicit file lists. Do not publish from the raw CLI directory. Check the manifest and SHA-256 file on the release. Each successful stable release automatically publishes four packages to npm. Do not move published tags.

[Repository metadata](../.github/metadata.json) contains the proposed About description, topic names and issue labels. GitHub does not apply these from a JSON file automatically. Review brand references and availability of the npm scope before any public release. Do not use unimplemented adapters as discovery keywords. Set the repository description and topics only after publication is approved.

## Automatic builds

The default branch owns the preview publisher in `.github/workflows/preview.yml`. It receives a successful Windows run, checks its manifest, filenames, commit and checksums, and uploads the eleven artifacts as a prerelease with a unique auto-push or auto-pr tag. It never checks out the PR or runs its scripts with a write token. These test releases do not change Latest or publish packages to npm. Builds from unmerged PRs can contain untrusted code.

## npm registry setup

Keep the workspace root private. The npm job publishes `@cross-agent/raccoon`, `@cross-agent/workbuddy`, `@cross-agent/cli` and `@cross-agent/orca` in that order. The other five adapters ship as GitHub assets only. Verify organization ownership and publishing rights, enable two-factor authentication and inspect the package dry run before the first publish. Publishing is public and the same package/version cannot be reused.

For each package, configure a [trusted publisher](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, owner `HuaHua-Technophile`, repository `Cross-Agent`, workflow `checks.yml`. Use the GitHub-hosted runner. The job has no named environment. The job uses OIDC without a long-lived npm secret. The initial bootstrap may require an interactive publish from the organization owner.

For a new package, npm requires an existing registry entry before [trust setup](https://docs.npmjs.com/cli/v11/commands/npm-trust/). [Staging](https://docs.npmjs.com/staged-publishing/) a reviewed earlier build creates a public placeholder. Leave that build unapproved and reserve the target version for the trusted workflow. Grant direct publish access and complete the first trusted publish within two days. Reject only the identified bootstrap stage after confirming the release.

Only a successful stable-tag GitHub Release can start the npm job. Existing versions are checked by SHA-512 integrity and never overwritten. If a failure occurs, inspect the registry before retrying. Do not retag a release or publish a different archive under an existing version. Confirm each registry tarball matches the corresponding release asset, verify the latest tag and run `npm audit signatures` after a clean registry install. Compare provenance with the tagged commit and workflow run.
