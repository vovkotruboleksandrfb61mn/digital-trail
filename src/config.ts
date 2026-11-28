/** Settings from the environment (.env in development). Secrets never leave this module's callers. */

import type { WebSearchConfig } from "./tools/websearch.js";

export function loadEnv(path = ".env"): void {
  try {
    process.loadEnvFile(path);
  } catch {
    // No .env file: rely on the real environment.
  }
}

export function webSearchConfig(): WebSearchConfig {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN ?? process.env.CLOUDFLARE_AI_GATEWAY_TOKEN;
  if (!accountId || !apiToken) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set");
  return {
    accountId,
    apiToken,
    provider: process.env.SEARCH_PROVIDER === "linkup" ? "linkup" : "ceramic",
    gatewayId: process.env.CLOUDFLARE_GATEWAY_ID ?? "default",
  };
}
