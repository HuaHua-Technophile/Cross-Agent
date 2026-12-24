# Local release checklist

1. Review the Windows version matrix, run `pnpm test` and `pnpm run test:desktop` on a compatible host. Real model requests require separate approval.
2. Stage only reviewed files. Run `node scripts/privacy.cjs`. Check staged changes and the archive contents manually. Do not include runtime state, message IDs or signing material.
3. Run `pnpm run pack:local` to create three local package tarballs. Test install and removal in a clean profile. Never assume that passing a fixture confirms a new vendor version.
4. Use a local version tag only after checks pass. This tree has no publication workflow.

[Repository metadata](../.github/metadata.json) contains the proposed About description, topic names and issue labels. GitHub does not apply these from a JSON file automatically. Review brand references and availability of the npm scope before any public release. Do not use unimplemented adapters as discovery keywords. Set the repository description and topics only after publication is approved.
