/** Verify which upstream provider served a request, via OpenRouter's generation API. */

import { Agent } from "@earendil-works/pi-agent-core";
import { loadEnv } from "../src/config.js";
import { MODELS, type ModelKey, openRouter } from "../src/llm.js";

loadEnv();
const key = process.env.OPENROUTER_API_KEY ?? process.env.OPENROUTER_API_TOKEN;
for (const k of Object.keys(MODELS) as ModelKey[]) {
  const { model, streamFn } = openRouter(k);
  const agent = new Agent({ initialState: { systemPrompt: "Answer in one word.", model, thinkingLevel: "low" }, streamFn });
  await agent.prompt("Say ok.");
  const m = agent.state.messages.at(-1);
  if (m?.role !== "assistant" || !m.responseId) {
    console.log(k, "no response id");
    continue;
  }
  let g: { provider_name?: string } | undefined;
  for (let i = 0; i < 15 && !g; i++) {
    await new Promise((r) => setTimeout(r, 2000)); // generation stats appear with a delay
    const res = await fetch(`https://openrouter.ai/api/v1/generation?id=${m.responseId}`, { headers: { Authorization: `Bearer ${key}` } });
    if (res.ok) g = ((await res.json()) as { data?: { provider_name?: string } }).data;
  }
  console.log(`${k}: served by ${g?.provider_name ?? "unknown"}`);
}
