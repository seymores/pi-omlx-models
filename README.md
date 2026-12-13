# pi-omlx-models

Dynamic model discovery for [oMLX](https://omlx.ai) servers in [Pi](https://pi.dev/).

Instead of hand-maintaining an `omlx` provider entry in `~/.pi/agent/models.json` every time you load or unload a model, this extension registers the `omlx` provider and queries the server's `GET /v1/models` endpoint at startup. Every model oMLX is serving becomes selectable in `/model` automatically.

## Install

```bash
pi install git:github.com/seymores/pi-omlx-models
```

Or try it once without installing:

```bash
pi -e git:github.com/seymores/pi-omlx-models
```

Requires a running oMLX server. No other setup.

## What it does

- **Startup discovery** — when Pi starts (and whenever it refreshes model catalogs, e.g. opening `/model`), the extension fetches `{base URL}/models` from oMLX and registers every served model as a chat model.
- **Helper filtering** — helpers are detected from the server's own `is_helper` flag, and models you hid in oMLX (`is_hidden`) stay hidden. Draft/speculative-decoding helpers (e.g. `...-Dflash2-...`) and non-chat model types (embeddings, audio, markitdown, …) never appear. `-mtp` models are kept: they're usually standalone chat models.
- **Capability mapping** — models reporting `model_type: "vlm"` get image input; others get text-only. Context window comes from the server's `max_model_len`.
- **Thinking levels** — taken from the server: `/v1/models/status` reports the levels each model's chat template actually renders (e.g. `off`/`low`/`high`/`xhigh`), and only those are offered. Levels a model doesn't support are hidden rather than silently remapped by oMLX. Servers without that endpoint fall back to the verified static map (`off`, `low`, `medium`, `high`, `xhigh`).
- **Accurate limits** — context window and output limit come from the server per model (`max_context_window`, `max_tokens`), clamped so the output limit never exceeds the context.
- **Useful failure when oMLX is down** — the discovered catalog is persisted to Pi's model store. You cannot chat while the server is down (nothing can), but the model ids keep resolving: you get `Connection error: ECONNREFUSED` instead of "model not found", sessions resume with the same model selected, and a model is already chosen when oMLX finishes auto-starting.
- **Fast and quiet** — discovery has its own 4s deadline (an unreachable LAN host otherwise stalls a catalog refresh for Pi's full 15s timeout), shares one in-flight request between startup and `/model`, and stays silent when the server simply isn't running.

## Configuration

Everything is auto-detected from oMLX's own config (`~/.omlx/settings.json`) — **no setup needed**:

- **API key** is read from `auth.api_key`, resolved on every request, so a key rotated in the oMLX app is picked up without restarting Pi.
- **Base URL** is built from `server.host` / `server.port` (wildcard binds like `0.0.0.0` are mapped to `127.0.0.1`).
- **Output limit** comes from `sampling.max_tokens`, clamped to each model's context window.

Key precedence:

1. `OMLX_API_KEY`
2. `auth.api_key` from `~/.omlx/settings.json` (when talking to the local server)
3. a credential stored with `/login omlx` (for remote servers, whose config isn't readable locally)
4. a placeholder — a keyless loopback oMLX ignores the header

oMLX's config deliberately outranks a stored credential: otherwise a key saved earlier would silently shadow a key you just changed in the oMLX app. Use `pi auth logout omlx` to clear one.

Environment variables override the detected values:

| Variable | Default |
|---|---|
| `OMLX_BASE_URL` | `http://{server.host}:{server.port}/v1` from `~/.omlx/settings.json`, else `http://127.0.0.1:8000/v1` |
| `OMLX_API_KEY` | `auth.api_key` from `~/.omlx/settings.json` |
| `OMLX_TIMEOUT_MS` | `4000` — discovery deadline |
| `OMLX_DEBUG` | unset — set to log discovery decisions to stderr |

Example:

```bash
OMLX_BASE_URL=http://192.168.1.10:8000/v1 OMLX_API_KEY=secret pi
```

## Notes

- Discovery runs in the interactive TUI at startup. `pi --list-models` shows the persisted snapshot; `pi update --models` only refreshes Pi's own remote catalogs, not extension providers.
- Failures that mean "oMLX isn't running" (connection refused, DNS, timeout) keep the cached catalog and stay quiet. An HTTP rejection (401/403) is surfaced instead, so a bad key isn't mistaken for an offline server.
- `pi auth check --provider omlx` reports the provider as unknown: the `pi auth` command doesn't load extensions. Use `pi --list-models`, or run Pi with `OMLX_DEBUG=1`, to check the wiring.
- Cost is reported as $0 — local inference.
- Provider id is `omlx`; models appear as `omlx/<model-id>`, vision models are labelled `vision`.

## How this compares

Other packages connect Pi to oMLX too. This one's angle is **zero configuration and small size**:

| | pi-omlx-models | @rolemodel/pi-omlx | pi-omlx-picker | pi-omlx-discovery |
|---|---|---|---|---|
| API key setup | none — read from oMLX's own config, per request | stored in `auth.json` | manual | never stored |
| Works when oMLX is down | model list + clear "connection refused" (can't chat either way) | models vanish | models vanish | models vanish |
| Multiple oMLX hosts | no (one server) | yes | no | no |
| Status command | no | `/omlx-status` | no | no |
| Size | ~14 KB | ~199 KB | ~61 KB | ~17 KB |

If you need multi-host support or a status command, use `@rolemodel/pi-omlx`. If you want the simplest possible "my local oMLX models in `/model`, no setup" package, this is it.

## License

MIT
