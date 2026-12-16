# Theme & Design Tokens  -  Multies

## Part 1: Compact Token Summary

- **Framework**: Tailwind CSS v4 (`@import "tailwindcss";` in `src/web/index.css` + `src/web/design-des1.css`)
- **Typography**:
  - Sans: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Inter Variable", Inter, system-ui, sans-serif`
  - Mono: `ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "JetBrains Mono Variable", monospace`
- **Light Mode Tokens (Current DES1)**:
  - `--color-bg`: `#f5f5f7`
  - `--color-surface`: `#ffffff`
  - `--color-elevated`: `#ffffff`
  - `--color-hover`: `#ebebef`
  - `--color-fill`: `#e8e8ed`
  - `--color-fg`: `#1d1d1f`
  - `--color-muted`: `#5a5a5f`
  - `--color-subtle`: `#606065`
  - `--color-line`: `rgb(0 0 0 / 0.09)`
  - `--color-line-strong`: `rgb(0 0 0 / 0.16)`
  - `--color-brand`: `#0066cc` (`--color-brand-hover`: `#0058b0`, `--color-brand-soft`: `rgb(0 102 204 / 0.1)`, `--color-brand-fg`: `#ffffff`)
  - `--color-ok`: `#17692c` (`--color-ok-soft`: `rgb(36 138 61 / 0.12)`)
  - `--color-warn`: `#8a4b00` (`--color-warn-soft`: `rgb(255 159 10 / 0.16)`)
  - `--color-bad`: `#b00017` (`--color-bad-soft`: `rgb(215 0 21 / 0.1)`)
- **Dark Mode Tokens (`[data-theme="dark"]`)**:
  - `--color-bg`: `#0c0c0d`, `--color-surface`: `#161618`, `--color-elevated`: `#1f1f22`
  - `--color-fg`: `#f5f5f7`, `--color-muted`: `#aeaeb2`, `--color-subtle`: `#9a9a9f`
  - `--color-brand`: `#0071e3`, `--color-brand-hover`: `#5ea4ff`
- **Radii**: `sm: 6px`, `md: 8px`, `lg: 10px`, `xl: 14px`, `2xl: 16px`
- **Shadows**:
  - `--shadow-card`: `0 1px 2px rgb(0 0 0 / 0.04), 0 1px 1px rgb(0 0 0 / 0.03)`
  - `--shadow-e1`: `0 0 0 0.5px rgb(0 0 0 / 0.05), 0 1px 2px rgb(0 0 0 / 0.05), 0 2px 6px -2px rgb(0 0 0 / 0.05)`
  - `--shadow-e2`: `0 0 0 0.5px rgb(0 0 0 / 0.05), 0 2px 4px -1px rgb(0 0 0 / 0.06), 0 8px 20px -6px rgb(0 0 0 / 0.10)`
  - `--shadow-pop`: `0 0 0 1px rgb(0 0 0 / 0.05), 0 12px 32px -8px rgb(0 0 0 / 0.18), 0 4px 10px -4px rgb(0 0 0 / 0.08)`
- **Motion**:
  - `--ease-out`: `cubic-bezier(0.22, 1, 0.36, 1)`
  - `--ease-spring`: `cubic-bezier(0.32, 0.72, 0, 1)`
  - Durations: `fast: 150ms`, `base: 200ms`, `slow: 260ms`

## Part 2: Raw Token Source (`src/web/index.css`)

```css
@theme {
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", "Segoe UI Variable Text", "Segoe UI", Roboto, "Inter Variable", Inter, system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "JetBrains Mono Variable", monospace;
  --color-bg: #f5f5f7;
  --color-surface: #ffffff;
  --color-elevated: #ffffff;
  --color-hover: #ebebef;
  --color-fill: #e8e8ed;
  --color-line: rgb(0 0 0 / 0.09);
  --color-line-strong: rgb(0 0 0 / 0.16);
  --color-fg: #1d1d1f;
  --color-muted: #5a5a5f;
  --color-subtle: #606065;
  --color-brand: #0066cc;
  --color-brand-hover: #0058b0;
  --color-brand-soft: rgb(0 102 204 / 0.1);
  --color-brand-fg: #ffffff;
  --color-ok: #17692c;
  --color-ok-soft: rgb(36 138 61 / 0.12);
  --color-warn: #8a4b00;
  --color-warn-soft: rgb(255 159 10 / 0.16);
  --color-bad: #b00017;
  --color-bad-soft: rgb(215 0 21 / 0.1);
}
```
