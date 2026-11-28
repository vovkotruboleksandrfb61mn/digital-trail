/** Check that both models answer through OpenRouter with ZDR routing. Costs a fraction of a cent. */

import { Agent } from "@earendil-works/pi-agent-core";
import { loadEnv } from "../src/config.js";
import { MODELS, type ModelKey, openRouter } from "../src/llm.js";

loadEnv();
for (const key of Object.keys(MODELS) as ModelKey[]) {
  const { model, streamFn } = openRouter(key);
  const agent = new Agent({
    initialState: { systemPrompt: "Відповідай українською, коротко.", model, thinkingLevel: "low" },
    streamFn,
  });
  await agent.prompt("Назви одним реченням головний ризик публічної домашньої адреси.");
  const m = agent.state.messages.at(-1);
  if (m?.role !== "assistant") continue;
  const text = m.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  console.log(`${key} | ${m.stopReason} | $${m.usage.cost.total.toFixed(5)} | ${text}${m.errorMessage ? ` | ${m.errorMessage}` : ""}`);
}
