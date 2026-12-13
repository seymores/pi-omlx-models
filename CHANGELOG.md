# Changelog

## [0.1.0] - 2026-12-13

- Initial release.
- Registers the `omlx` provider and discovers models from `GET /v1/models` at startup.
- Maps `vlm` models to text+image input, context window from `max_model_len`.
- Applies oMLX-verified thinking levels: off, low, medium, high, xhigh.
- Persists the discovered catalog for offline fallback.
- Configurable via `OMXL_BASE_URL` and `OMXL_API_KEY`.
