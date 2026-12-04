# Contributing to Soroban TTL Sentinel

Thank you for your interest in contributing to **Soroban TTL Sentinel**! We welcome bug fixes, features, tests, observability integrations, and documentation improvements from the Stellar and Soroban developer community.

## Monorepo Structure

| Package / App | Path | Description |
|---|---|---|
| `@soroban-sentinel/core` | [`packages/core`](packages/core) | Core SDK: `SorobanTtlInspector`, XLM state-rent forecaster, `SorobanTtlKeeper`, and `AlertDispatcher` |
| `@soroban-sentinel/cli` | [`packages/cli`](packages/cli) | CLI & daemon (`inspect`, `forecast`, `extend`, `restore`, `watch`, `init`) |
| `@soroban-sentinel/dashboard` | [`apps/dashboard`](apps/dashboard) | Live React + Vite + Tailwind browser dashboard & interactive config generator |

## Prerequisites

- **Node.js** `v22+` (CI uses Node `22`)
- **pnpm** `v12+` (CI uses `12.23.0`)

## Local Setup

1. **Fork and clone** the repository:
   ```bash
   git clone https://github.com/<your-username>/soroban-ttl-sentinel.git
   cd soroban-ttl-sentinel
   ```

2. **Install dependencies**:
   ```bash
   pnpm install --config.dangerously-allow-all-builds=true
   ```

3. **Build all packages** (`core` → `cli` → `dashboard`):
   ```bash
   pnpm run build
   ```

4. **Run all unit tests**:
   ```bash
   pnpm run test
   ```
   - `@soroban-sentinel/core` runs Vitest (`pnpm --filter @soroban-sentinel/core test`).
   - `@soroban-sentinel/cli` runs `node --test` (`pnpm --filter @soroban-sentinel/cli test`).

5. **Run the web dashboard locally**:
   ```bash
   pnpm run dev:dashboard
   ```

## Development & PR Workflow

1. **Create a branch** from `main` using a descriptive prefix:
   - `feat/<short-name>` for new features
   - `fix/<short-name>` for bug fixes
   - `docs/<short-name>` for documentation
   - `test/<short-name>` for test coverage
2. **Keep PRs focused** on a single issue or logical change.
3. **Follow Conventional Commits** where possible (e.g., `feat(core): ...`, `fix(cli): ...`, `test(core): ...`, `docs: ...`).
4. **Verify locally before opening a PR**:
   ```bash
   pnpm run test && pnpm run build
   ```
5. **Reference the issue** in your PR description (e.g., `Closes #12`) and include the output or summary of your local verification.

## Stellar Wave / Drips Wave Contributors

If you are contributing through the **Stellar Wave / Drips Wave** program:
- Comment on the open issue you plan to work on before starting so maintainers can assign it and avoid duplicate work.
- Follow the acceptance criteria listed in the issue and include test coverage for new behavior or bug fixes.
- Include your verification steps (e.g., `pnpm run test`, `pnpm run build`, or CLI/dashboard screenshots) in the PR template.

## Security Reminder

- **Never commit** Stellar secret keys (`S...`), live Slack/Discord webhook URLs, or personal `sentinel.config.json` files.
- Use `SOROBAN_KEEPER_SECRET` or other environment variables for signing keys, and test transactions with `--dry-run` first.

## Code of Conduct

All contributors are expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
