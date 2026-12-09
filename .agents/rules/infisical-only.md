# Infisical-Only Secret & Environment Rule

**Infisical is the ONLY source of truth for ALL environment variables and secrets — including local development, Docker Compose, GitHub Actions CI, and test suites (`pytest`, `vitest`, E2E).**

## Strict Prohibitions

1. **No placeholders** — never write dummy/placeholder strings (e.g. `ci-validation-placeholder`, `change-me`, `test-key-*`, `dummy-*`).
2. **No fallbacks** — never use shell defaults (`${VAR:-default}`), Python defaults (`os.environ.setdefault(...)`, `Field(default=...)` for secrets/URLs), or JS fallbacks (`process.env.X || "..."`).
3. **No hardcoded test env blocks** — never put `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_URL`, `AUTH_SECRET`, or stub settings directly in GitHub Actions `env:`, `services:`, `conftest.py`, or test helpers.
4. **No `.env` files** — never create, commit, or source `.env` or `.env.example` files.
5. **No test environments or test credentials** — tests must run against the existing product environment selected by `.infisical.json`; never require a separate `test` environment, `NODE_ENV=test`, a test JWT secret, or a test-only service credential. For external boundaries, use deterministic in-process mocks that preserve the production interface.

## Required Usage

- **GitHub Actions CI / CD:** Load environment variables strictly via `./.github/actions/infisical` using `secrets.INFISICAL_CLIENT_ID` and `secrets.INFISICAL_CLIENT_SECRET` against the product's `.infisical.json` `projectId` and `secretsPath`.
- **Local dev & tests:** Always execute commands through `bash CmdHelper/setup/with-infisical.sh <product-dir> <command>`.

## When Something Is Missing

- **Never work around missing secrets or variables.** Let the command fail fast and immediately report to the user the exact missing Infisical folder, environment (`dev` / `staging` / `prod`), key name, or GitHub Actions secret so they can add it in Infisical or GitHub.
