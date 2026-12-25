# Local release checklist

1. Review the Windows version matrix, run `pnpm test` and `pnpm run test:desktop` on a compatible host. Real model requests require separate approval.
2. Stage only reviewed files. Run `node scripts/privacy.cjs`. Check staged changes and the archive contents manually. Do not include runtime state, message IDs or signing material.
3. Run `pnpm run pack:local` to create three local package tarballs. Test install and removal in a clean profile. Never assume that passing a fixture confirms a new vendor version.
4. Run `pnpm build` from a clean commit. Windows CI validates JavaScript, compiles Python in a temporary directory and bundles a source ZIP, three adapter/CLI tarballs, SHA-256 checksums and a commit manifest. Download the build from the [Actions run](https://github.com/HuaHua-Technophile/Cross-Agent/actions/workflows/checks.yml). Artifacts expire after 30 days.
5. Push a stable semantic version tag after reviewing the target commit. For example, `git tag -a v0.2.1 -m "Cross-Agent 0.2.1"` and `git push origin v0.2.1`. A local tag alone has no effect. Only a push of a tag matching vMAJOR.MINOR.PATCH publishes a non-prerelease GitHub Release. Each successful branch push and pull request build publishes an automatic GitHub prerelease. A manual build only produces a CI artifact.
6. The tag sets the version inside the downloaded bundle and three packages. Stamping happens in a disposable checkout. Automatically generated GitHub source archives reflect the exact Git tree, so install from `Cross-Agent-Windows.zip`. Check the manifest and SHA-256 file on the release. Only stable releases can enter the optional npm job. Do not move published tags.

[Repository metadata](../.github/metadata.json) contains the proposed About description, topic names and issue labels. GitHub does not apply these from a JSON file automatically. Review brand references and availability of the npm scope before any public release. Do not use unimplemented adapters as discovery keywords. Set the repository description and topics only after publication is approved.

## Automatic builds

The default branch owns the preview publisher in `.github/workflows/preview.yml`. It receives a successful Windows run, checks its manifest, filenames, commit and checksums, and uploads the six artifacts as a prerelease with a unique auto-push or auto-pr tag. It never checks out the PR or runs its scripts with a write token. These test releases do not change Latest or publish packages to npm. Builds from unmerged PRs can contain untrusted code.

## npm registry setup

Keep the workspace root private. The three public packages use the @cross-agent scope. Verify organization ownership and publishing rights, enable two-factor authentication and inspect the package dry run before the first publish. Publishing is public and the same package/version cannot be reused.

For each package, configure a [trusted publisher](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, owner `HuaHua-Technophile`, repository `Cross-Agent`, workflow `checks.yml`. Use the GitHub-hosted runner. The job has no named environment. After all three trusts have been configured, set the repository Actions variable `NPM_PUBLISH_ENABLED` to `true`. Leave it unset or false until then. The job uses OIDC without a long-lived npm secret. The initial bootstrap may require an interactive publish from the organization owner.

Only a successful stable-tag GitHub Release can start the npm job. Existing versions are checked by SHA-512 integrity and never overwritten. If a failure occurs, inspect the registry before retrying. Do not retag a release or publish a different archive under an existing version.
