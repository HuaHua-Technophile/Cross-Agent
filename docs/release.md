# Local release checklist

1. Review the Windows version matrix, run `pnpm test` and `pnpm run test:desktop` on a compatible host. Real model requests require separate approval.
2. Stage only reviewed files. Run `node scripts/privacy.cjs`. Check staged changes and the archive contents manually. Do not include runtime state, message IDs or signing material.
3. Run `pnpm run pack:local` to create three local package tarballs. Test install and removal in a clean profile. Never assume that passing a fixture confirms a new vendor version.
4. Run `pnpm build` from a clean commit. Windows CI validates JavaScript, compiles Python in a temporary directory and bundles a source ZIP, three adapter/CLI tarballs, SHA-256 checksums and a commit manifest. Download the build from the [Actions run](https://github.com/HuaHua-Technophile/Cross-Agent/actions/workflows/checks.yml). Artifacts expire after 30 days.
5. Use a version tag only after checks pass. CI builds do not publish a release or push to npm.

[Repository metadata](../.github/metadata.json) contains the proposed About description, topic names and issue labels. GitHub does not apply these from a JSON file automatically. Review brand references and availability of the npm scope before any public release. Do not use unimplemented adapters as discovery keywords. Set the repository description and topics only after publication is approved.
