# pi-omlx-models

Dynamic model discovery for [oMLX](https://omlx.ai) servers in [Pi](https://pi.dev/).

Instead of hand-maintaining an `omlx` provider entry in `~/.pi/agent/models.json` every
time you load or unload a model, this extension registers the `omlx` provider and asks the
server what it is serving. Every model oMLX exposes becomes selectable in `/model`
automatically, with its real context window, output limit and thinking levels.

## Install

```bash
pi install git:github.com/seymores/pi-olmx-models
```

Try it once without installing:

```bash
pi -e git:github.com/seymores/pi-olmx-models
```

Requires a running oMLX server. No other setup.

## What it does

- **Live discovery** — on startup and whenever Pi refreshes model catalogs (opening
  `/model`, for instance), the extension reads `GET /v1/models` for the list of served
  models and `GET /v1/models/status` for their metadata. Load a model into oMLX and it
  appears; unload it and it goes away.
- **Real thinking levels** — `/v1/models/status` reports the levels each model's chat
  template actually renders (for Qwen4: `off`, `low`, `high`, `xhigh`). Only those are
  offered, so you never pick a level that oMLX silently remaps to a different one.
  Servers without that endpoint fall back to the verified static map
  (`off`, `low`, `medium`, `high`, `xhigh`).
- **Real limits** — context window from `max_context_window` / `model_context_length`,
  output limit from the model's own `max_tokens`, always clamped to the context window.
- **Only usable chat models** — helpers are filtered by the server's `is_helper` flag and
  models you hid in oMLX by `is_hidden`. Non-chat types (embeddings, audio, markitdown, …)
  never appear, and `model_type: "vlm"` models get image input and a `vision` label.
  `-mtp` models are kept: they are usually standalone chat models.
- **Fast, quiet, and honest about failure** — discovery has its own 4s deadline, shares one
  in-flight request between startup and `/model`, and stays silent when oMLX simply isn't
  running.

### When oMLX is not running

You cannot chat with an unavailable server — nothing can. What the extension gives you is
a *useful* failure instead of a confusing one. The discovered catalog is persisted in Pi's
model store, so model ids keep resolving:

| | with this extension | without a catalog |
|---|---|---|
| `pi --list-models` | lists the models | lists nothing |
| Sending a message | `Connection error: ECONNREFUSED` | `Model "omlx/…" not found` |
| Session resume | keeps the same model selected | id becomes unresolvable |

That helps in three narrow cases: oMLX is still auto-starting while Pi is already up, you
resume a session whose model is an oMLX one, and you need the error to point at the server
rather than at your config. The trade-off is that the model list advertises models that
will not answer until oMLX is back.

## Configuration

Everything is auto-detected from oMLX's own config (`~/.omlx/settings.json`) — **no setup
needed**:

- **API key** comes from `auth.api_key`, resolved on every request, so a key rotated in the
  oMLX app is picked up without restarting Pi.
- **Base URL** comes from `server.host` / `server.port` (wildcard binds such as `0.0.0.0`
  are mapped to `127.0.0.1`).
- **Default output limit** comes from `sampling.max_tokens`, used for models that do not
  report their own.

Key precedence:

1. `OMLX_API_KEY`
2. `auth.api_key` from `~/.omlx/settings.json` (when talking to the local server)
3. a credential stored with `/login omlx` (for remote servers, whose config isn't readable
   locally)
4. a placeholder — a keyless loopback oMLX ignores the header

oMLX's config deliberately outranks a stored credential: otherwise a key saved earlier
would silently shadow a key you just changed in the oMLX app. Clear one with
`pi auth logout omlx`.

Environment variables override the detected values:

| Variable | Default | Purpose |
|---|---|---|
| `OMLX_BASE_URL` | `http://{server.host}:{server.port}/v1` from `~/.omlx/settings.json`, else `http://127.0.0.1:8000/v1` | Server to talk to; use this for an oMLX on another machine |
| `OMLX_API_KEY` | `auth.api_key` from `~/.omlx/settings.json` | API key override |
| `OMLX_TIMEOUT_MS` | `4000` | Discovery deadline |
| `OMLX_DEBUG` | unset | Log discovery decisions to stderr |

Examples:

```bash
# oMLX on another machine
OMLX_BASE_URL=http://192.168.1.10:8000/v1 OMLX_API_KEY=secret pi

# see what discovery decided
OMLX_DEBUG=1 pi
```

### Tuning one model

`models.json` overrides apply on top of the provider, so anything discovered can be
adjusted without forking the extension:

```json
{
  "providers": {
    "omlx": {
      "modelOverrides": {
        "Qwen4-35B-A3B-MLX-8bit": {
          "maxTokens": 16384,
          "thinkingLevelMap": { "medium": null, "max": null }
        }
      }
    }
  }
}
```

## Notes

- Discovery runs whenever Pi refreshes catalogs. Print mode (`pi -p`) does not refresh
  catalogs, so it starts faster and uses whatever the store already holds.
- `pi --list-models` shows the persisted snapshot. `pi update --models` only refreshes Pi's
  own remote catalogs, not extension providers.
- Failures that mean "oMLX isn't running" (connection refused, DNS, timeout) keep the cached
  catalog and stay quiet. An HTTP rejection (401/403) is surfaced instead, so a bad key is
  not mistaken for an offline server.
- `pi auth check --provider omlx` reports the provider as unknown because the `pi auth`
  command does not load extensions. Use `pi --list-models` or `OMLX_DEBUG=1` instead.
- Cost is reported as $0 — local inference. Provider id is `omlx`; models appear as
  `omlx/<model-id>`.

## How this compares

Other packages connect Pi to local model servers too. This one's angle is **zero
configuration, accurate metadata, and a small single file**.

| | pi-omlx-models | @rolemodel/pi-omlx | pi-omlx-picker | pi-omlx-discovery |
|---|---|---|---|---|
| API key setup | none — read from oMLX's own config, per request | stored in `auth.json` | manual | never stored |
| Model list when the server is down | kept, with a clear "connection refused" | not advertised | not advertised | not advertised |
| Multiple oMLX hosts | no (one server) | yes | no | no |
| Status command | no | `/omlx-status` | no | no |
| Size | ~14 KB | ~199 KB | ~61 KB | ~17 KB |

Competitor details come from their published package descriptions; only
[`pi-lmstudio`](https://github.com/stakira/pi-lmstudio) was read in source, since it is the
closest analogue. It targets LM Studio's native API and adds multi-server support and a
resync after every agent cycle; it unregisters servers that go away, needs a config file
for anything beyond `127.0.0.1:1234`, and leaves thinking-level mapping to Pi's
autodetection.

If you need multi-host support or a status command, use `@rolemodel/pi-omlx`. If you want
the simplest "my local oMLX models in `/model`, no setup" package, this is it.

## Development

The extension is one file, `extensions/omlx-models.ts`. Point Pi at a checkout to test
changes without publishing:

```bash
pi -e ./extensions/omlx-models.ts
```

Pin a version in `settings.json` when you want stability:

```bash
pi install git:github.com/seymores/pi-olmx-models@v0.5.2
```

## License

MIT
