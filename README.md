# Usage

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A minimalist, zero-overhead Antigravity Aux Pane plugin for tracking token consumption, prompt cache hit rate, activity trends, and model distribution across Antigravity App and Antigravity CLI.

## Features

- **Full-Lifetime This Chat Usage**: Tracks cumulative token consumption, prompt cache hit rate, request count, and model breakdown across the active conversation — automatically rolling up descendant subagents and swarm workers with a proportional `Main` vs `Subagents` split.
- **Calendar & Rolling Global Windows (App + CLI)**: Switch seamlessly between `This Chat` and global time windows — Calendar (`Today`, `Week` from Monday 00:00, `Month` from 1st 00:00) or Rolling (`24h`, `7d`, `30d`) via the top-right swap button, with your window preferences persisted automatically. Merges Antigravity App and CLI databases with cross-database request-ID deduplication.
- **Token Composition & Smooth Activity Trends**: Visualizes `Cached`, `Uncached`, conditional `Cache Write`, and `Output` tokens in a proportional bar, paired with a smooth monotone area trend chart on global periods featuring a highlighted peak point and in-place hover readout.
- **Model Family Distribution**: Merges thinking/effort tiers into clean base model families using live metadata from the local Antigravity Language Server (`GetAvailableModels`) with disk persistence for retired models. Expand multi-model rows on click for per-model I/O and request counts; narrow panes automatically simplify rows to model name and share percentage.
- **Native Host Theming**: Automatically follows Antigravity Light and Dark theme variables, centers cleanly on wide panes (`max-width: 560px`), and pauses background polling when hidden.

## Design Principles

- **Zero Prompt Overhead**: Ships strictly as an Aux Pane Sidecar plugin — no skills, MCP servers, rules, hooks, or `suggestedPrompts`. Adds **0 tokens** to system prompts and triggers **0 agent turns**.
- **Read-Only & Local-First**: Reads local Antigravity SQLite state and local Language Server metadata only, with zero external network traffic.
- **Pure Node.js, Zero Dependencies**: Built with standard Node.js ESM and built-in `node:sqlite`. No `npm install`, no native addons, and no build step.

## Requirements

- **Node.js `>= 22.13.0`** (required for unflagged built-in `node:sqlite`; **Node.js 24 LTS** recommended).
- Works with both local and remote Antigravity hosts (including WSL and SSH).

### Troubleshooting: Node.js `PATH`

Antigravity's Language Server resolves `node` from its inherited `PATH`. If you manage Node with NVM (or another version manager) and the Language Server launches in a non-interactive shell, it may resolve an older system binary (such as `/usr/bin/node`).

If the panel reports that `node:sqlite` is unavailable, symlink your Node `22.13+` binary into `/usr/local/bin/node` and reload Antigravity:

```bash
sudo ln -sf "$(command -v node)" /usr/local/bin/node
```

## Installation

### From GitHub

```bash
agy plugin install https://github.com/meissa1217/agy-usage
```

### From a Local Clone

```bash
git clone https://github.com/meissa1217/agy-usage.git
agy plugin install ./agy-usage
```

## Opening the Panel

1. Open the Antigravity Aux Pane (right sidebar).
2. Click the **`+`** menu in the Aux Pane tab bar and select **Usage** (or launch it from the Overview **Plugins** row).

## Privacy & Data Scope

- **Read-only local files**: Reads conversation databases and summaries only under `~/.gemini/antigravity` and `~/.gemini/antigravity-cli`.
- **Local RPC only**: Queries the local Antigravity Language Server (`GetAvailableModels`) for live model metadata. No data leaves your machine.
- **Managed cache directory**: Persists lightweight index, catalog, and UI preference files (`model-catalog.json`, `usage-index-v1.json`, `prefs.json`) strictly inside Antigravity's managed sidecar data directory (`~/.gemini/antigravity/sidecar_data/agy-usage/usage/data`, provided via `ANTIGRAVITY_EXECUTABLE_DATA_DIR`).

## Development & Testing

Run the unit test suite (requires Node.js `>= 22.13.0`):

```bash
node --test tests/*.test.mjs
```

Validate the plugin manifest and structure against Antigravity's strict schema:

```bash
agy plugin validate --strict .
```

## License

[MIT](./LICENSE)
