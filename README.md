# pi-olmx-models

Dynamic model discovery for [oMLX](https://omlx.ai) servers in [Pi](https://github.com/earendil-works/pi).

Instead of hand-maintaining an `omlx` provider entry in `~/.pi/agent/models.json` every time you load or unload a model, this extension registers the `omlx` provider and queries the server's `GET /v1/models` endpoint at startup. Every model oMLX is serving becomes selectable in `/model` automatically.

## Install

```bash
pi install git:github.com/seymores/pi-olmx-models
```

Or try it once without installing:

```bash
pi -e git:github.com/seymores/pi-olmx-models
```

Requires a running oMLX server. No other setup.

## What it does

- **Startup discovery** — when Pi starts (and whenever it refreshes model catalogs, e.g. opening `/model`), the extension fetches `{base URL}/models` from oMLX and registers every served model as a chat model.
- **Capability mapping** — models reporting `model_type: "vlm"` get image input; others get text-only. Context window comes from the server's `max_model_len`.
- **Thinking levels** — each discovered model gets the oMLX-verified reasoning map: `off`, `low`, `medium`, `high`, `xhigh` (verified against oMLX's `reasoning_effort` chat-template handling; `minimal` and `max` are hidden). Models whose templates don't support these values fall back gracefully on the oMLX side.
- **Offline fallback** — the discovered catalog is persisted to Pi's model store. If oMLX is down when Pi starts, the last known model list still works.

## Configuration

Environment variables (optional):

| Variable | Default |
|---|---|
| `OMXL_BASE_URL` | `http://127.0.0.1:8000/v1` |
| `OMXL_API_KEY` | `1234` (oMLX default) |

Example:

```bash
OMXL_BASE_URL=http://192.168.1.10:8000/v1 pi
```

If you set `OMXL_API_KEY`, oMLX must be configured to require an API key.

## Notes

- Discovery runs in the interactive TUI at startup. `pi --list-models` shows the persisted snapshot; `pi update --models` only refreshes Pi's own remote catalogs, not extension providers.
- Cost is reported as $0 — local inference.
- Provider id is `omlx`; models appear as `omlx/<model-id>`.

## License

MIT
