# Zolexora design system

`@zolexora/design-system` is the canonical source for shared web theme tokens.

Web applications must import the tokens before their app CSS:

```css
@import "tailwindcss";
@import "@zolexora/design-system/tokens.css";
```

Use the semantic variables (`--page-bg`, `--surface`, `--ink`, `--muted`,
`--border`, `--accent`, `--accent-ink`, `--accent-soft`, `--ring`, and the
`--success`, `--warning`, and `--danger` roles) instead of app-specific hex values.
`ThemeProvider` implementations must toggle the `dark` class and
`data-theme="dark"` on `<html>` so the same light/dark contract works everywhere.

To change the Zolexora palette, edit `src/tokens.css` once and then validate all
web consumers. Do not create a second token file in an application.
