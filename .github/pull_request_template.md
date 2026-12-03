## What and why

<!-- What changes, and the problem it solves. Title must be a Conventional Commit: feat(fleetcores): ..., fix!: ... -->

Closes #

## Products / areas touched

<!-- e.g. Applications/FleetCores, Applications/AuthGuard, WorkSpace/auth-client, .github -->

## How it was verified

<!-- Commands run and their result: pnpm --filter <pkg> test, pytest, docker compose config, manual steps -->

## Checklist

- [ ] Follows [AGENTS.md](../AGENTS.md) (images built only in GitHub CI from the repo root, GHCR `image:` + `pull_policy: missing`, no `build:` in compose)
- [ ] No secrets, `.env` files or secret defaults; new keys added to Infisical and listed in `Documents/secrets.md`
- [ ] Ports changed? `Documents/ports.md` updated
- [ ] Shared code changed? Every consumer still builds
- [ ] Docs updated (product README / `Documents/`)

<!-- Specialised templates: append ?template=backend.md | frontend.md | infrastructure.md | release.md to the PR URL. -->
