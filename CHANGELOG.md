# Changelog

## [0.5.2] - 2026-12-13

Documentation only.

- README rewritten for the 0.5.x behaviour: both endpoints (`/v1/models` for ids and
  `/v1/models/status` for metadata), per-model thinking levels, real limits, and what
  discovery deliberately does *not* do.
- Added an honest table of what persisting the catalog buys when oMLX is down.
- Added key precedence, `models.json` per-model tuning, version pinning, and a short
  development section.
- Comparison table reduced to facts taken from each package's published description, with
  only pi-lmstudio read in source. Unverified "refreshes while Pi runs" row removed.

## [0.5.1] - 2026-12-13

Documentation only. The persisted catalog was described as "works when oMLX is down",
which overstates it: no client can chat while the server is down. What persistence
actually provides is a correct `ECONNREFUSED` instead of "model not found", stable model
ids for session resume, and a model already selected once oMLX finishes auto-starting.

## [0.5.0] - 2026-12-13

Uses oMLX's richer status endpoint for per-model metadata instead of guessing.

- **Thinking levels come from the server.** `/v1/models/status` reports
  `reasoning_levels`, the levels each model's chat template actually renders, and only
  those are offered. Previously every model advertised `medium`, which oMLX silently
  remapped to `high` for Qwen4 — an offered level that did nothing distinct.
- **Helper detection uses `is_helper`** from the server instead of a model-name pattern.
  Models hidden in oMLX (`is_hidden`) are skipped too.
- **Per-model limits**: context window from `max_context_window`/`model_context_length`
  and the output limit from the model's own `max_tokens`.
- Non-reasoning models are now reported as `reasoning: false` instead of advertising
  thinking levels they don't have.
- Graceful degradation: if `/v1/models/status` is missing (older server) or rejected
  (inference-only key), discovery continues with `/v1/models` and the static level map.
  The model list stays authoritative for accepted ids, so aliases are preserved.

## [0.4.0] - 2026-12-13

Reworked to follow Pi's provider best practices (the shape of Pi's own llama.cpp
provider) and to fix the inefficiencies of the 0.3.0 implementation.

- Registers a **native provider** via `createProvider`, so Pi handles catalog restore,
  generation-checked publishing, and unknown-type filtering. The hand-rolled
  cache/restore/abort logic is gone.
- **API key is resolved per request** instead of once at load, so a key rotated in the
  oMLX app works without restarting Pi.
- **Fixed precedence bug**: a credential stored in `auth.json` silently shadowed the key
  from `~/.omlx/settings.json`, so a rotated key would 401 forever. oMLX's own config now
  outranks a stored credential for the local server.
- **Bounded discovery**: own 4s deadline (`OMLX_TIMEOUT_MS`). An unreachable LAN host used
  to stall a catalog refresh for the caller's full 15s timeout.
- **Single-flight discovery**: startup and `/model` share one request instead of fetching twice.
- **Distinguishes failure kinds**: unreachable server keeps the cached catalog quietly; HTTP
  401/403 is surfaced instead of being mistaken for an offline server.
- **Explicit `compat`**: sends `max_tokens` (not the autodetected `max_completion_tokens`),
  drops `store` support, keeps `reasoning_effort` on.
- **Output limit** from oMLX's `sampling.max_tokens`, clamped to each model's context window,
  instead of a hardcoded 32768.
- No file I/O at module load; oMLX settings are read lazily and cached for 1s.
- `authHeader` crash risk removed (an empty key no longer throws at registration).
- Added `OMLX_DEBUG` logging and a `vision` label on VLM entries.

## [0.3.0] - 2026-12-13

- Filter out draft/speculative-decoding helper models (e.g. DFlash drafters) and non-chat model types (embeddings, audio, markitdown, …) so only real chat models are registered. `-mtp` models are kept.
- README: comparison with other oMLX packages.

## [0.2.0] - 2026-12-13

- Read the API key automatically from oMLX's own config (`~/.omlx/settings.json`, `auth.api_key`); environment variables still override.
- Build the base URL from oMLX's configured `server.host`/`server.port` (wildcard binds map to loopback).
- Re-read the key on every discovery refresh.

## [0.1.0] - 2026-12-13

- Initial release.
- Registers the `omlx` provider and discovers models from `GET /v1/models` at startup.
- Maps `vlm` models to text+image input, context window from `max_model_len`.
- Applies oMLX-verified thinking levels: off, low, medium, high, xhigh.
- Persists the discovered catalog for offline fallback.
- Configurable via `OMXL_BASE_URL` and `OMXL_API_KEY`.
