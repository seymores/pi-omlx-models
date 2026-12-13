/**
 * oMLX dynamic model discovery for Pi.
 *
 * Registers oMLX as a native Pi provider, so every model the local oMLX server
 * is serving shows up in `/model` without editing models.json.
 *
 * Design notes (matches Pi's own llama.cpp provider):
 *  - The provider is built with `createProvider`, so Pi restores the persisted
 *    catalog for offline/cache-only startup and publishes refreshes
 *    transactionally. We only supply `fetchModels`.
 *  - Authentication resolves per request through `auth.apiKey.resolve`, so a
 *    key rotated in the oMLX app is picked up without restarting Pi.
 *  - Discovery has its own short deadline and fails fast, because an
 *    unreachable host (LAN oMLX that went away, VPN drop) otherwise stalls a
 *    catalog refresh for the caller's full 15s timeout.
 *
 * Environment overrides:
 *   OMLX_BASE_URL    e.g. http://192.168.1.10:8000/v1
 *   OMLX_API_KEY     overrides the key read from oMLX's config
 *   OMLX_TIMEOUT_MS  discovery deadline, default 4000
 *   OMLX_DEBUG=1     log discovery decisions to stderr
 */
import { createProvider, openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { isModelType } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const PROVIDER_ID = "omlx";
const DEFAULT_BASE_URL = "http://127.0.0.1:8000/v1";
const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_CONTEXT_WINDOW = 131_072;
const DEFAULT_MAX_TOKENS = 32_768;
const SETTINGS_TTL_MS = 1_000;
const SETTINGS_PATH = join(homedir(), ".omlx", "settings.json");

interface OMLXSettings {
	server?: { host?: string; port?: number };
	auth?: { api_key?: string };
	sampling?: { max_tokens?: number };
}

interface OMLXModelEntry {
	id: string;
	model_type?: string;
	max_model_len?: number;
}

/** The subset of `/v1/models/status` this extension reads. */
interface StatusEntry {
	id: string;
	model_type?: string;
	is_helper?: boolean;
	is_hidden?: boolean;
	max_context_window?: number;
	model_context_length?: number;
	max_tokens?: number;
	/** Levels the model's chat template actually renders, e.g. ["off","low","high","xhigh"]. */
	reasoning_levels?: string[] | null;
}

// Chat-capable model types reported by oMLX. Everything else (markitdown,
// audio_tts, embeddings, rerankers, …) is not selectable as a chat model.
const CHAT_MODEL_TYPES = new Set(["llm", "vlm"]);

// Draft/speculative-decoding helpers oMLX serves alongside a chat model. oMLX
// hides them itself when model.hide_helper_models is on; this is a client-side
// fallback so filtering works whatever the server config says. It deliberately
// does not match "-mtp": MTP models are usually standalone chat models.
const HELPER_NAME_PATTERN = /dflash|draft/i;

// Verified against oMLX's reasoning_effort handling: "off" disables thinking,
// low/medium/high/xhigh are native chat-template levels. Used only when the
// server cannot report per-model `reasoning_levels`.
const FALLBACK_THINKING_MAP: Record<string, string | null> = {
	off: "off",
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: null,
};

// Set explicitly instead of relying on baseUrl autodetection: for a loopback
// URL Pi would otherwise send `max_completion_tokens` (oMLX documents
// `max_tokens`) and advertise `store` support to a server that has none.
const COMPAT = {
	supportsStore: false,
	supportsReasoningEffort: true,
	supportsUsageInStreaming: true,
	supportsStrictMode: false,
	maxTokensField: "max_tokens",
} as const;

const COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function debug(message: string): void {
	if (process.env.OMLX_DEBUG) console.error(`[omlx] ${message}`);
}

let settingsCache: { at: number; value: OMLXSettings } | undefined;

/** oMLX's own config, cached briefly so per-request auth does no repeated I/O. */
async function readSettings(): Promise<OMLXSettings> {
	const now = Date.now();
	if (settingsCache && now - settingsCache.at < SETTINGS_TTL_MS) return settingsCache.value;
	let value: OMLXSettings = {};
	try {
		value = JSON.parse(await readFile(SETTINGS_PATH, "utf8")) as OMLXSettings;
	} catch {
		// Missing or malformed config is normal (oMLX not installed, first run).
	}
	settingsCache = { at: now, value };
	return value;
}

function stripTrailingSlash(url: string): string {
	return url.replace(/\/+$/, "");
}

/** A wildcard bind is not dialable; talk to loopback instead. */
function dialableHost(host: string): string {
	return host === "0.0.0.0" || host === "::" || host === "*" ? "127.0.0.1" : host;
}

async function resolveBaseUrl(): Promise<string> {
	return (await resolveTarget()).baseUrl;
}

interface Target {
	baseUrl: string;
	/** The key oMLX itself is configured with, when this base URL comes from oMLX's local config. */
	keyFromSettings?: string;
}

/**
 * Where to talk to, and whether oMLX's own config is authoritative for the key.
 * A base URL taken from the local config means the local server, so its key is
 * the truth; a base URL from the environment may be another machine, whose key
 * we cannot read and which therefore falls back to a stored credential.
 */
async function resolveTarget(): Promise<Target> {
	const settings = await readSettings();
	const fromEnv = process.env.OMLX_BASE_URL?.trim();
	if (fromEnv) return { baseUrl: stripTrailingSlash(fromEnv) };
	const { server } = settings;
	const baseUrl =
		server?.host && server.port ? `http://${dialableHost(server.host)}:${server.port}/v1` : DEFAULT_BASE_URL;
	const configuredKey = settings.auth?.api_key;
	const keyFromSettings =
		typeof configuredKey === "string" && configuredKey.trim() ? configuredKey.trim() : undefined;
	return { baseUrl, keyFromSettings };
}

/**
 * The key oMLX expects, in precedence order:
 *   1. OMLX_API_KEY (explicit override)
 *   2. oMLX's own config, when the base URL is the local server
 *   3. a credential stored through /login, for remote servers
 *   4. a placeholder: a keyless loopback oMLX ignores the header, and this
 *      keeps the provider "configured" for Pi instead of hiding models
 *      behind an auth prompt.
 * oMLX's config must outrank a stored credential, or rotating the key in the
 * oMLX app would be silently shadowed by a stale saved key.
 */
async function resolveApiKey(
	credential: { type: string; key?: string } | undefined,
	target: Target,
): Promise<string> {
	const fromEnv = process.env.OMLX_API_KEY?.trim();
	if (fromEnv) return fromEnv;
	if (target.keyFromSettings) return target.keyFromSettings;
	if (credential?.type === "api_key" && credential.key) return credential.key;
	return "local";
}

function discoveryTimeout(): AbortSignal {
	const configured = Number(process.env.OMLX_TIMEOUT_MS);
	const ms = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
	return AbortSignal.timeout(ms);
}

function networkCode(error: unknown): string | undefined {
	const candidate = error as { code?: string; cause?: { code?: string }; name?: string } | undefined;
	return candidate?.cause?.code ?? candidate?.code;
}

/** True for "the server is not there", which is expected and must stay quiet. */
function isServerUnreachable(error: unknown): boolean {
	if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return true;
	return (
		networkCode(error) === "ECONNREFUSED" ||
		networkCode(error) === "ENOTFOUND" ||
		networkCode(error) === "EHOSTUNREACH" ||
		networkCode(error) === "ENETUNREACH" ||
		networkCode(error) === "ECONNRESET" ||
		networkCode(error) === "ETIMEDOUT" ||
		networkCode(error) === "UND_ERR_CONNECT_TIMEOUT"
	);
}

function isChatModel(entry: OMLXModelEntry): boolean {
	if (entry.model_type && !CHAT_MODEL_TYPES.has(entry.model_type)) return false;
	return !HELPER_NAME_PATTERN.test(entry.id);
}

/** Every Pi thinking level, in order. */
const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * Thinking support for one model.
 *
 * `/v1/models/status` reports the levels a model's chat template actually
 * renders (`reasoning_levels`), which is authoritative: sending a level the
 * template does not know makes oMLX silently fall back to a nearby one, so an
 * offered-but-unsupported level would be a lie. Levels absent from the map are
 * hidden from `/thinking`, hence the explicit `null`s.
 *
 * Without status data (older server, restricted key) the verified static map
 * is used instead.
 */
function thinkingFor(rich: StatusEntry | undefined): {
	reasoning: boolean;
	thinkingLevelMap?: Record<string, string | null>;
} {
	const levels = rich?.reasoning_levels;
	if (!Array.isArray(levels)) return { reasoning: true, thinkingLevelMap: FALLBACK_THINKING_MAP };
	// No levels at all, or nothing that turns thinking on: not a reasoning model.
	if (!levels.some((level) => level !== "off")) return { reasoning: false };
	const thinkingLevelMap: Record<string, string | null> = {};
	for (const level of PI_LEVELS) thinkingLevelMap[level] = levels.includes(level) ? level : null;
	return { reasoning: true, thinkingLevelMap };
}

function positiveInteger(value: unknown): number | undefined {
	return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : undefined;
}

function toPiModel(
	entry: OMLXModelEntry,
	rich: StatusEntry | undefined,
	baseUrl: string,
	fallbackMaxTokens: number,
) {
	const modelType = rich?.model_type ?? entry.model_type;
	const vision = modelType === "vlm";
	// Prefer what the server reports for the loaded/configured model.
	const contextWindow =
		positiveInteger(rich?.max_context_window) ??
		positiveInteger(rich?.model_context_length) ??
		positiveInteger(entry.max_model_len) ??
		DEFAULT_CONTEXT_WINDOW;
	const maxTokens = positiveInteger(rich?.max_tokens) ?? fallbackMaxTokens;
	const thinking = thinkingFor(rich);
	return {
		type: "chat" as const,
		id: entry.id,
		name: entry.id,
		api: "openai-completions" as const,
		provider: PROVIDER_ID,
		baseUrl,
		input: (vision ? ["text", "image"] : ["text"]) as ("text" | "image")[],
		reasoning: thinking.reasoning,
		...(thinking.thinkingLevelMap && { thinkingLevelMap: thinking.thinkingLevelMap }),
		cost: COST,
		contextWindow,
		// Never advertise more output than the model can hold.
		maxTokens: Math.min(maxTokens, contextWindow),
		compat: COMPAT,
		...(vision && { label: "vision" }),
	};
}

interface Catalog {
	models: OMLXModelEntry[];
	/** Per-model metadata from `/v1/models/status`; undefined when that endpoint is unavailable. */
	status?: Map<string, StatusEntry>;
}

/** One in-flight discovery per server, so startup and /model never double-fetch. */
const inflight = new Map<string, Promise<Catalog>>();

function request(baseUrl: string, path: string, apiKey: string, signal: AbortSignal): Promise<Response> {
	return fetch(`${baseUrl}${path}`, {
		headers: { Authorization: `Bearer ${apiKey}` },
		signal: AbortSignal.any([signal, discoveryTimeout()]),
	});
}

/**
 * `/v1/models/status` carries `is_helper`, `is_hidden`, `reasoning_levels` and
 * per-model limits. It is optional: older servers lack it and a restricted
 * (inference-only) key may be rejected by it, neither of which should break
 * discovery.
 */
async function fetchStatus(
	baseUrl: string,
	apiKey: string,
	signal: AbortSignal,
): Promise<Map<string, StatusEntry> | undefined> {
	const res = await request(baseUrl, "/models/status", apiKey, signal);
	if (!res.ok) {
		debug(`/v1/models/status unavailable (HTTP ${res.status}); using basic metadata`);
		return undefined;
	}
	const body = (await res.json()) as { models?: StatusEntry[] };
	if (!Array.isArray(body.models)) return undefined;
	return new Map(body.models.map((entry) => [entry.id, entry]));
}

async function fetchCatalog(baseUrl: string, apiKey: string, signal: AbortSignal): Promise<Catalog> {
	const url = `${baseUrl}/models`;
	// The model list is authoritative for which ids requests accept; status only
	// enriches it, so a status failure must never fail discovery.
	const res = await request(baseUrl, "/models", apiKey, signal);
	if (res.status === 401 || res.status === 403) {
		throw new Error(
			`oMLX rejected the API key (HTTP ${res.status}). Update ~/.omlx/settings.json or OMLX_API_KEY.`,
		);
	}
	if (res.status === 404) {
		throw new Error(`oMLX returned 404 for ${url}; check OMLX_BASE_URL.`);
	}
	if (!res.ok) throw new Error(`oMLX /models returned HTTP ${res.status}`);
	const body = (await res.json()) as { data?: OMLXModelEntry[] };
	if (!Array.isArray(body.data)) throw new Error("oMLX /models returned an unexpected payload");

	let status: Map<string, StatusEntry> | undefined;
	try {
		status = await fetchStatus(baseUrl, apiKey, signal);
	} catch (error) {
		if (signal.aborted) throw error;
		if (!isServerUnreachable(error)) debug(`status metadata skipped: ${String(error)}`);
	}
	return { models: body.data, status };
}

function discover(baseUrl: string, apiKey: string, signal: AbortSignal): Promise<Catalog> {
	const key = `${baseUrl}\u0000${apiKey}`;
	const pending = inflight.get(key);
	if (pending) return pending;
	const fetched = fetchCatalog(baseUrl, apiKey, signal).finally(() => inflight.delete(key));
	inflight.set(key, fetched);
	return fetched;
}

export default async function (pi: ExtensionAPI) {
	const baseUrl = await resolveBaseUrl();
	const configuredMaxTokens = (await readSettings()).sampling?.max_tokens;
	const maxTokens =
		Number.isSafeInteger(configuredMaxTokens) && (configuredMaxTokens as number) > 0
			? (configuredMaxTokens as number)
			: DEFAULT_MAX_TOKENS;

	const provider = createProvider({
		id: PROVIDER_ID,
		name: "oMLX (local)",
		baseUrl,
		auth: {
			apiKey: {
				name: "oMLX API key",
				login: async (interaction) => {
					const key = (
						await interaction.prompt({
							type: "secret",
							message: "oMLX API key (leave empty for a keyless local server)",
						})
					).trim();
					return { type: "api_key", key: key || undefined };
				},
				// Always resolvable: a keyless loopback oMLX is a valid setup.
				check: async ({ credential }) => ({
					type: "api_key",
					source: credential ? "stored credential" : "oMLX settings",
				}),
				resolve: async ({ credential }) => {
					const target = await resolveTarget();
					return {
						auth: { apiKey: await resolveApiKey(credential, target), baseUrl: target.baseUrl },
						source: credential ? "stored credential" : "oMLX settings",
					};
				},
			},
		},
		models: [],
		api: openAICompletionsApi(),
		fetchModels: async (context) => {
			// Keep the restored catalog on any failure that means "no server
			// right now"; throwing here would only add noise, and returning []
			// would overwrite the cache with nothing.
			const cached = (context.stored?.models ?? []).filter(
				(model) => model.provider === PROVIDER_ID && isModelType(model, "chat"),
			);
			const target = await resolveTarget();
			const currentBaseUrl = target.baseUrl;
			const apiKey = await resolveApiKey(context.credential ?? undefined, target);
			debug(
				`target ${currentBaseUrl} (key from ${
					process.env.OMLX_API_KEY ? "OMLX_API_KEY" : target.keyFromSettings ? "oMLX settings" : "credential/placeholder"
				})`,
			);

			let catalog: Catalog;
			try {
				catalog = await discover(currentBaseUrl, apiKey, context.signal);
			} catch (error) {
				if (context.signal.aborted) return [];
				if (isServerUnreachable(error)) {
					debug(`oMLX unreachable at ${currentBaseUrl}; using ${cached.length} cached model(s)`);
					return cached;
				}
				throw error;
			}
			if (context.signal.aborted) return [];

			const seen = new Set<string>();
			const models = catalog.models
				.filter((entry) => {
					if (seen.has(entry.id)) return false;
					seen.add(entry.id);
					const rich = catalog.status?.get(entry.id);
					// Ground truth when the server reports it; the name pattern is only
					// a fallback for servers without /v1/models/status.
					if (rich) {
						if (rich.is_hidden || rich.is_helper) return false;
						const type = rich.model_type ?? entry.model_type;
						return !type || CHAT_MODEL_TYPES.has(type);
					}
					return isChatModel(entry);
				})
				.map((entry) => toPiModel(entry, catalog.status?.get(entry.id), currentBaseUrl, maxTokens));

			debug(
				`oMLX at ${currentBaseUrl}: ${catalog.models.length} served, ${models.length} chat` +
					(catalog.status ? " (rich metadata)" : " (basic metadata)"),
			);

			// Nothing to offer and nothing cached: keep whatever the store had
			// instead of persisting an empty catalog.
			return models.length === 0 && cached.length > 0 ? cached : models;
		},
	});

	pi.registerProvider(provider);
}
