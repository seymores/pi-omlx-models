# Changelog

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
