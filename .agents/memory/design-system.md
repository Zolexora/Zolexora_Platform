# Universal design-system memory

The repository-wide web theme is owned by `WorkSpace/design-system` and published
as `@zolexora/design-system`. The canonical token file is
`WorkSpace/design-system/src/tokens.css`.

When a user asks to change the Zolexora theme, update that file first, then
validate all web consumers. Applications must import the package and must not
keep duplicate color-token blocks. The shared contract uses semantic variables
(`--page-bg`, `--surface`, `--surface-solid`, `--surface-soft`, `--ink`,
`--muted`, `--border`, `--accent`, `--accent-soft`, and `--ring`) and the
`dark`/`data-theme="dark"` HTML markers.

Existing product-local palettes are migration debt. When an app is changed,
migrate the touched UI to this package; do not expand another local palette or
replace a product identity in an unrelated change.

This memory is durable guidance; the enforceable instructions live in
`.agents/rules/universal-design-system.md` and `AGENTS.md`.
