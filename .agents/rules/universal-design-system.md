# Universal Zolexora Design System Rule

**`@zolexora/design-system` ([WorkSpace/design-system/src/tokens.css](../../WorkSpace/design-system/src/tokens.css)) is the ONLY source of truth for ALL web color palettes, semantic tokens, and light/dark theme contracts across the Zolexora Platform.**

## Strict Prohibitions

1. **No duplicate token blocks** — never copy or redefine `:root` / `[data-theme="dark"]` palette tokens locally in an app's CSS (`--bg-page`, `--text-primary`, etc.) instead of importing `@zolexora/design-system/tokens.css`.
2. **No hard-coded theme hexes** — never introduce hard-coded background, surface, border, or text hex values in new UI or entry CSS when a canonical design token exists.
3. **No partial theme toggles** — never toggle only `data-theme` or only `.dark`; never hardcode a dark-only or light-only default that ignores the user's saved choice or OS `prefers-color-scheme` on first visit.
4. **No cross-app CSS coupling** — shared components must consume canonical semantic tokens, never another application's CSS selectors or local token names.

## Required Usage

- **Web package & CSS entry:** Every web app must declare `"@zolexora/design-system": "workspace:*"` in `package.json` and import `@zolexora/design-system/tokens.css` immediately after Tailwind and before any app-specific CSS (`@import "@zolexora/design-system/tokens.css";`).
- **Canonical semantic variables:** Build UI using `--page-bg`, `--surface`, `--surface-solid`, `--surface-soft`, `--ink`, `--muted`, `--border`, `--accent`, `--accent-ink`, `--accent-soft`, `--ring`, `--success`, `--warning`, and `--danger` (plus their `-soft` / `-border` variants).
- **Theme contract on `<html>`:** Theme providers and inline anti-FOUC bootstrap scripts must toggle **both** `document.documentElement.classList.toggle('dark', isDark)` and `document.documentElement.dataset.theme = isDark ? 'dark' : 'light'`, persist the user's choice, and fall back to `window.matchMedia('(prefers-color-scheme: dark)')` on first visit (and OS changes until the user explicitly chooses).
- **Tailwind v4 dark variant:** Apps using Tailwind CSS v4 must declare `@custom-variant dark (&:where(.dark, .dark *, [data-theme="dark"], [data-theme="dark"] *));`.
- **Native / mobile apps:** Map the same semantic roles (`pageBg`, `surface`, `ink`, `muted`, `border`, `accent`) into platform-native theme objects; never invent a conflicting Zolexora brand palette.

## Change & Exception Procedure

1. Edit [WorkSpace/design-system/src/tokens.css](../../WorkSpace/design-system/src/tokens.css) first for any shared palette or semantic token change.
2. Confirm every affected web consumer imports `@zolexora/design-system/tokens.css` and run consumer `typecheck` / `build` checks.
3. Any intentional product-specific color exception must be explicitly documented in [Documents/architecture.md](../../Documents/architecture.md#universal-design-system). Existing product-local palettes are migration debt and must be migrated to `@zolexora/design-system` whenever touched.
