# Developer workflow

This guide is for contributors and for users who need to build `eos-mcp-server` from a source checkout. For a normal installation, download a package from the [latest GitHub release](https://github.com/aristanetworks/eos-mcp-server/releases/latest) and follow the [README](../README.md).

## Requirements

- Node.js 26+
- npm

## Build from source

From the repository root:

```bash
npm install
make build
```

Run the built CLI directly:

```bash
node dist/index.js serve --inventory path/to/inventory.yml
```

For development without compiling first:

```bash
npm run dev -- serve --inventory path/to/inventory.yml
```

## Make a local installation

To expose the command from a checkout:

```bash
npm install
make build
npm link
```

Or install the checkout directly:

```bash
npm install -g /absolute/path/to/eos-mcp-server
```

Remove a linked installation later with:

```bash
npm unlink -g @aristanetworks/eos-mcp-server
```

## Package a release artifact

```bash
make pack
```

This performs a clean build and produces `aristanetworks-eos-mcp-server-<version>.tgz`, which can be installed with `npm install -g ./aristanetworks-eos-mcp-server-<version>.tgz`. `npm pack` also rebuilds through the `prepack` hook.

## Publish to npm

The package is published as `@aristanetworks/eos-mcp-server`. Pushing a `v*` tag runs `.github/workflows/release.yml`, which tests, packs, publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, no token secret), and creates the GitHub release. Tags containing `-alpha`, `-beta`, or `-rc` publish under the `next` dist-tag; other tags publish as `latest`. Published versions carry npm provenance attestations.

## Verify changes

```bash
make test
make typecheck
```

The repository's [AGENTS.md](../AGENTS.md) lists all common commands and architectural guidance.

## Linting

`npm run lint` runs [Oxlint](https://oxc.rs/docs/guide/usage/linter) with type-aware rules, then `scripts/static-policy.mjs`. Every rule is on by default, including new ones that arrive with an Oxlint upgrade.

- Fix the code rather than suppressing a finding.
- If the code cannot reasonably change, suppress one line, name the rule and give the reason: `// oxlint-disable-next-line plugin/rule -- reason`. The static policy rejects any other form, and Oxlint reports suppressions that are no longer needed.
- Turn a rule off in `.oxlintrc.json`, under the comment that states why, when it would need many suppressions or only makes the code more complex without making it safer.

`tsconfig.json` follows the same policy: every strictness flag is on except `isolatedDeclarations`, which would need hand-written types for each Zod schema, and `skipLibCheck: false`, which only reports errors inside dependencies.
