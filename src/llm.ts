/**
 * Models via OpenRouter, restricted on every request to zero-data-retention endpoints.
 * GLM-5.3 prefers Mistral (FR) then Nebius with no fallback; GLM-5.3-Flash (development
 * and the cheap arm of the evaluation) may use any ZDR provider except Chinese hosts.
 */

import { type Model, type OpenRouterRouting, createModels, createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

const BASE_URL = "https://openrouter.ai/api/v1";

const ZDR: OpenRouterRouting = { zdr: true, data_collection: "deny" };

export const MODELS = {
  "glm-5.3": {
    id: "z-ai/glm-5.3",
    routing: { ...ZDR, order: ["mistral", "nebius"], allow_fallbacks: false },
    // USD per million tokens at the preferred endpoints (OpenRouter list prices, 2026-10).
    cost: { input: 1.4, output: 4.4, cacheRead: 0, cacheWrite: 0 },
  },
  "glm-5.3-flash": {
    id: "z-ai/glm-5.3-flash",
    routing: { ...ZDR, ignore: ["z-ai", "siliconflow"] },
    cost: { input: 0.15, output: 0.5, cacheRead: 0, cacheWrite: 0 },
  },
} as const satisfies Record<string, { id: string; routing: OpenRouterRouting; cost: Model<"openai-completions">["cost"] }>;

export type ModelKey = keyof typeof MODELS;

export function openRouter(key: ModelKey) {
  const spec = MODELS[key];
  const model: Model<"openai-completions"> = {
    id: spec.id,
    name: spec.id,
    api: "openai-completions",
    provider: "openrouter-zdr",
    baseUrl: BASE_URL,
    reasoning: true,
    input: ["text"],
    cost: spec.cost,
    contextWindow: 1_000_000,
    maxTokens: 32_000,
    compat: { thinkingFormat: "openrouter", openRouterRouting: spec.routing },
  };
  const provider = createProvider({
    id: "openrouter-zdr",
    name: "OpenRouter (ZDR only)",
    baseUrl: BASE_URL,
    auth: { apiKey: envApiKeyAuth("OpenRouter API key", ["OPENROUTER_API_KEY", "OPENROUTER_API_TOKEN"]) },
    models: [model],
    api: openAICompletionsApi(),
  });
  const models = createModels();
  models.setProvider(provider);
  return { model, streamFn: models.streamSimple.bind(models) };
}
