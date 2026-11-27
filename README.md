# Usage for Antigravity

A streamlined, fully offline Antigravity sidecar panel for tracking processed tokens, prompt cache hit rates, and per-model or per-scope usage trends.

> **Upstream attribution**: Forked from [ahmetdotsh/agy-usage](https://github.com/ahmetdotsh/agy-usage) (MIT License) and tailored for personal, token-focused local analytics.

## Install

```bash
agy plugin install https://github.com/meissa1217/agy-usage
```

## Features

- **Purely local & offline token analytics**: Reads local Antigravity SQLite/protobuf conversation records with WAL-aware fingerprint caching, zero token overhead, and no external pricing requests.
- **Flexible time windows**: Switch between `12h` (default), `24h`, `7d`, and `30d` — hourly resolution for `12h`/`24h` and daily resolution for `7d`/`30d` with an interactive smooth area chart.
- **Dynamic model grouping**: Automatically groups usage by base model slug (stripping effort/variant suffixes) with per-model token share, cache hit rate, and click-to-solo filtering.
- **Conversation, project & surface scoping**: Defaults to **This conversation** when active (falling back to **All usage**), and filters by registered Antigravity projects, Desktop app, CLI, or IDE via a dark-theme-friendly custom dropdown.
- **Token totals & composition**: Displays processed tokens, cached input (with cache hit rate), uncached input, output, and a proportional token-type bar.

## Key Changes from Upstream

- Removed API-equivalent cost estimation, Tokens/Cost mode switching, and remote pricing sync.
- Removed the bottom Model/Session breakdown table to keep the side pane compact.
- Switched periods to `12h` / `24h` / `7d` / `30d` (default `12h`).
- Replaced the hardcoded model family list with dynamic grouping by base model slug.
- Replaced the native scope `<select>` with a dark-theme-friendly in-DOM dropdown and defaulted scope to the active conversation.
- Made the `sidecar_sdk` fallback path cross-platform via `os.homedir()`.

## Usage

Open the panel using the sidecar `+` button (`Usage`) or ask Antigravity:

> Open the Usage panel

## License

[MIT](LICENSE) — Original work Copyright (c) 2026 Ahmet Sahin; modifications Copyright (c) 2026 meissa1217.
