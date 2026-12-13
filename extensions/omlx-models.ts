/**
 * oMLX dynamic model discovery for Pi.
 *
 * Registers the local oMLX server as a provider and queries GET {baseUrl}/models
 * at startup (and whenever Pi refreshes model catalogs), so every model loaded
 * in oMLX becomes selectable without editing models.json.
 *
 * The discovered catalog is persisted to Pi's models store, so the last known
 * list still works when oMLX is down at startup.
 *
 * Config via environment:
 *   OMLX_BASE_URL  (default http://127.0.0.1:8000/v1)
 *   OMLX_API_KEY   (default "1234", the oMLX default)
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BASE_URL = process.env.OMXL_BASE_URL ?? "http://127.0.0.1:8000/v1";
const API_KEY = process.env.OMXL_API_KEY ?? "1234";

// Verified against oMLX's reasoning_effort handling: "off" disables thinking,
// low/medium/high/xhigh are native chat-template levels. Models whose templates
// do not support these values fall back gracefully on the oMLX side.
const THINKING_LEVEL_MAP = {
	off: "off",
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: null,
};

const COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

interface OMLXModelEntry {
	id: string;
	model_type?: string;
	max_model_len?: number;
}

export default function (pi: ExtensionAPI) {
	pi.registerProvider("omlx", {
		name: "oMLX (local)",
		baseUrl: BASE_URL,
		apiKey: API_KEY,
		authHeader: true,
		api: "openai-completions",
		async refreshModels(context) {
			// Cache-only phase or offline init: reuse the last persisted catalog.
			if (!context.allowNetwork) {
				return (context.stored?.models as unknown[]) ?? [];
			}
			try {
				const res = await fetch(`${BASE_URL}/models`, {
					headers: { Authorization: `Bearer ${API_KEY}` },
					signal: context.signal,
				});
				if (!res.ok) throw new Error(`oMLX /models returned HTTP ${res.status}`);
				const body = (await res.json()) as { data?: OMLXModelEntry[] };
				const discovered = (body.data ?? []).map((m) => ({
					type: "chat" as const,
					id: m.id,
					name: m.id,
					api: "openai-completions" as const,
					provider: "omlx" as const,
					baseUrl: BASE_URL,
					input: (m.model_type === "vlm" ? ["text", "image"] : ["text"]) as ("text" | "image")[],
					reasoning: true,
					thinkingLevelMap: THINKING_LEVEL_MAP,
					cost: COST,
					contextWindow: m.max_model_len ?? 131072,
					maxTokens: 32768,
				}));
				// Persist so the catalog survives oMLX downtime and shows in `pi --list-models`.
				await context.publish({
					persist: { models: discovered as never[], checkedAt: Date.now() },
				});
				return discovered;
			} catch {
				// Server unreachable: fall back to the persisted catalog so Pi still starts.
				return (context.stored?.models as unknown[]) ?? [];
			}
		},
	});
}
