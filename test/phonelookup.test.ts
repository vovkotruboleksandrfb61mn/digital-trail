/** phone_lookup: variant generation, mention collection, namesake guard. */

import { describe, expect, it } from "vitest";
import { collectPhoneMentions, pageNamesPerson, phoneVariants } from "../src/tools/phonelookup.js";
import type { SearchItem } from "../src/tools/websearch.js";

const cfg = { accountId: "a", apiToken: "t", provider: "ceramic", gatewayId: "g" } as const;

describe("phoneVariants", () => {
  it("builds the formats people publish numbers in", () => {
    expect(phoneVariants("+380671234567")).toEqual([
      "671234567",
      "0671234567",
      "067 123 45 67",
      "067-123-45-67",
      "67 123 45 67",
    ]);
  });

  it("is empty for junk input", () => {
    expect(phoneVariants("abc")).toEqual([]);
  });
});

describe("collectPhoneMentions", () => {
  const item = (url: string, title?: string, description?: string): SearchItem => ({ url, title, description });

  it("keeps only items that literally contain a variant of the number", async () => {
    const fetchImpl = (async (url: string) => {
      if (String(url).includes("cloudflare")) {
        return new Response(
          JSON.stringify({
            items: [
              item("https://example.org/seller", "Продам Milan", "телефон 067 123 45 67"),
              item("https://example.org/other", "Unrelated page", "nothing here"),
            ],
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;
    const { items, queries } = await collectPhoneMentions("+380671234567", cfg, fetchImpl);
    expect(items.map((i) => i.url)).toEqual(["https://example.org/seller"]);
    expect(queries).toContain('"0671234567"');
  });

  it("survives a failing provider", async () => {
    const fetchImpl = (async () => new Response("err", { status: 500 })) as unknown as typeof fetch;
    const { items } = await collectPhoneMentions("+380671234567", cfg, fetchImpl);
    expect(items).toEqual([]);
  });
});

describe("pageNamesPerson", () => {
  it("requires every word of the full name", () => {
    const it1 = { url: "u", title: "Андрій Коваленко — контакти", description: "тел. 067 123 45 67" };
    expect(pageNamesPerson("Андрій Коваленко", it1)).toBe(true);
    const it2 = { url: "u", title: "Інший Андрій", description: "067 123 45 67" };
    expect(pageNamesPerson("Андрій Коваленко", it2)).toBe(false);
  });
});
