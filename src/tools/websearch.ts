/** `web_search`: Cloudflare Web Search API (AI Gateway), ZDR providers only. */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

export interface WebSearchConfig {
  accountId: string;
  apiToken: string;
  /** Ceramic and Linkup support zero data retention; Exa does not and is never used. */
  provider: "ceramic" | "linkup";
  gatewayId: string;
  limit?: number;
}

export interface SearchItem {
  url: string;
  title?: string;
  description?: string;
}

const params = Type.Object({
  query: Type.String({ description: "Search query. Must contain one of the user's verified identifiers or a registered lead." }),
});

/** Raw web search returning items (title, url, snippet). Shared by the tool and harness steps. */
export async function searchWeb(cfg: WebSearchConfig, query: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<{ items: SearchItem[]; provider: string }> {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/websearch/`;
  const call = (provider: string) =>
    fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, provider, limit: cfg.limit ?? 10, options: { gateway: { id: cfg.gatewayId } } }),
      signal,
    });

  // Ceramic (cheapest) answers HTTP 502 to any Cyrillic query (observed 2026-10-09), so those go
  // straight to Linkup; Ceramic server errors on other queries also fall back to Linkup.
  const order = /[\u0400-\u04FF]/.test(query) ? ["linkup"] : [...new Set([cfg.provider, "linkup"])];
  for (const [i, provider] of order.entries()) {
    const res = await call(provider);
    if (res.ok) {
      const json = (await res.json()) as { items?: SearchItem[]; result?: { items?: SearchItem[] } };
      return { items: json.items ?? json.result?.items ?? [], provider };
    }
    if (res.status >= 500 && i < order.length - 1) continue;
    throw new Error(`web search failed (${provider}): HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  throw new Error("web search: no provider available");
}

export function webSearchTool(cfg: WebSearchConfig, fetchImpl: typeof fetch = fetch): AgentTool<typeof params, { urls: string[]; provider: string }> {
  return {
    name: "web_search",
    label: "Web search",
    description: "Search the web. Returns titles, URLs and snippets.",
    parameters: params,
    execute: async (_id, { query }, signal) => {
      const { items, provider } = await searchWeb(cfg, query, fetchImpl, signal);
      const lines = items.map((it, i) => `${i + 1}. ${it.title ?? ""}\n   ${it.url}\n   ${it.description ?? ""}`);
      return {
        content: [{ type: "text", text: lines.length ? lines.join("\n") : "No results." }],
        details: { urls: items.map((it) => it.url), provider },
      };
    },
  };
}
