# Universal Zolexora design system

This rule applies to every web application in the repository.

## Single source of truth

- The canonical web theme package is `@zolexora/design-system`.
- Its source of truth is `WorkSpace/design-system/src/tokens.css`.
- Every web app must import `@zolexora/design-system/tokens.css` before its own CSS.
- A theme, palette, spacing, or semantic color change starts in the shared package. Do not copy the token block into an app.

## Theme contract

- Use semantic variables (`--page-bg`, `--surface`, `--surface-solid`, `--surface-soft`, `--ink`, `--muted`, `--border`, `--accent`, `--accent-soft`, and `--ring`).
- Theme providers must toggle both the `dark` class and `data-theme="dark"` on `<html>`.
- Persist the user's theme choice using the app's existing settings mechanism and respect the system preference on first visit.
- New UI must not introduce hard-coded palette hex values when a design token exists. Product-specific colors require a documented exception.
- Shared components must consume semantic tokens, not another application's CSS selectors or local token names.

## Change procedure

1. Edit the shared token package.
2. Confirm every affected web consumer imports the package.
3. Run the relevant consumer typecheck/build commands.
4. Record intentional product-specific exceptions in the architecture documentation.

Mobile/native apps may map the same semantic names into platform-native theme systems; they must not invent a conflicting Zolexora brand palette.

Existing product-local palettes are migration debt. When an existing app is
updated, migrate its touched UI to the shared package rather than expanding the
local palette; do not silently replace a product's entire visual identity in an
unrelated change.
