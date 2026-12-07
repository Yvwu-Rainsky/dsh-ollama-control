# AGENTS.md

Guidance for coding agents working in this repo.

## Project

`dsh-ollama-control` — a DeepSeek Harness plugin that adds an Ollama console to
the DSH web UI: service start/stop, VRAM and resident-model status, and per-model
system-prompt injection through a local adapter on `127.0.0.1:11435`.

## Layout

| Path | What lives there |
| --- | --- |
| `index.js` | Host side: `webServer` routes under `/ollama-console/*` |
| `client.js` | Browser side: footer button + overlay panel (plain `h()` calls, no JSX) |
| `ollama-adapter.v3.cjs` | The proxy that injects prompts and forces thinking off |
| `install.ps1` | Installs and starts the adapter on Windows |
| `test/` | Node test files, run with `test/run-all.mjs` |
| `docs/` | `CHANGELOG.md`, `TROUBLESHOOT.md`, and the agent config below |

## Commands

```powershell
node test/run-all.mjs          # full suite
node test/test-<name>.mjs      # one file
```

Run the full suite before calling anything done. It exits non-zero on failure.

## Conventions that bite

- **PowerShell 5.1 needs a UTF-8 BOM** for `.ps1` files containing non-ASCII. A
  file without one parses as mojibake and fails with misleading syntax errors.
- **`webServer.register` keys uniqueness on `(kind, path)` and ignores `method`.**
  One handler per path; dispatch on `request.method` inside it.
- **Qwen3.5 thinks by default.** `message.content` stays empty and the whole
  budget goes to `thinking`, which reads as a hang in any client that renders
  only `content`. Send `think: false` (native) or `reasoning_effort: "none"`.
- **`maxLength` on the persona textarea silently truncates.** It is not a
  validation error, so a long prompt just gets cut.

## Agent skills

### Issue tracker

Issues live as GitHub issues, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical triage roles, each label string equal to its role name. See `docs/agents/triage-labels.md`.

### Domain docs

single-context — one `GLOSSARY.md` at the repo root plus `docs/adr/`. See `docs/agents/domain.md`.
