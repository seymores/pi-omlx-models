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
 * API key resolution order:
 *   1. OMLX_API_KEY environment variable
 *   2. auth.api_key from oMLX's own config (~/.omlx/settings.json)
 *   3. "1234" (oMLX default)
 *
 * Base URL resolution order:
 *   1. OMLX_BASE_URL environment variable
 *   2. http://{server.host}:{server.port}/v1 from ~/.omlx/settings.json
 *   3. http://127.0.0.1:8000/v1
 *
 * Note: the key used for chat requests is fixed when the extension loads.
 * If you change the key in oMLX, restart Pi (or /reload) to pick it up.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface OMLXGlobalSettings {
	server?: { host?: string; port?: number };
	auth?: { api_key?: string };
}

function readOMlxSettings(): OMLXGlobalSettings {
	try {
		return JSON.parse(readFileSync(join(homedir(), ".omlx", "settings.json"), "utf8")) as OMLXGlobalSettings;
	} catch {
		return {};
	}
}

function normalizeHost(host: string): string {
	// A wildcard bind is not dialable; talk to loopback instead.
	return host === "0.0.0.0" || host === "::" || host === "*" ? "127.0.0.1" : host;
}

function resolveBaseUrl(): string {
	if (process.env.OMXL_BASE_URL) return process.env.OMXL_BASE_URL;
	const { server } = readOMlxSettings();
	if (server?.host && server?.port) return `http://${normalizeHost(server.host)}:${server.port}/v1`;
	return "http://127.0.0.1:8000/v1";
}

function resolveApiKey(): string {
	return process.env.OMXL_API_KEY ?? readOMlxSettings().auth?.api_key ?? "1234";
}

const BASE_URL = resolveBaseUrl();
const API_KEY = resolveApiKey();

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

// Chat-capable model types reported by oMLX. Everything else (markitdown,
// audio_tts, embeddings, rerankers, ...) is not selectable as a chat model.
const CHAT_MODEL_TYPES = new Set(["llm", "vlm"]);

// Draft/speculative-decoding helpers that oMLX serves alongside a chat model
// (e.g. "...-Dflash2-MLX-8bit" used as another model's dflash draft). They are
// not meant to be picked as chat models. oMLX hides these itself when
// model.hide_helper_models is on; this is a client-side fallback so filtering
// works regardless of server config. Deliberately does NOT match "-mtp":
// MTP models are often standalone chat models.
const HELPER_NAME_PATTERN = /dflash|draft/i;

interface OMLXModelEntry {
	id: string;
	model_type?: string;
	max_model_len?: number;
}

function isChatModel(m: OMLXModelEntry): boolean {
	if (m.model_type && !CHAT_MODEL_TYPES.has(m.model_type)) return false;
	if (HELPER_NAME_PATTERN.test(m.id)) return false;
	return true;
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
				// Re-read the key so discovery keeps working if oMLX's config changed
				// since Pi started (chat requests still use the key from load time).
				const apiKey = process.env.OMXL_API_KEY ?? readOMlxSettings().auth?.api_key ?? API_KEY;
				const res = await fetch(`${BASE_URL}/models`, {
					headers: { Authorization: `Bearer ${apiKey}` },
					signal: context.signal,
				});
				if (!res.ok) throw new Error(`oMLX /models returned HTTP ${res.status}`);
				const body = (await res.json()) as { data?: OMLXModelEntry[] };
				const chatModels = (body.data ?? []).filter(isChatModel);
				const discovered = chatModels.map((m) => ({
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
