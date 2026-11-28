import { describe, expect, it } from "vitest";
import { collectRegistryAffiliations } from "../src/tools/registry.js";

const NAME = "Коваленко Андрій Петрович";

// DuckDuckGo HTML links the name to two company codes (the user's and a namesake's).
const ddgHtml = `
  <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://opendatabot.ua/c/10000001")}">ТОВ Приклад Лабс</a>
  <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://clarity-project.info/edr/42153245")}">ТОВ Чужа</a>
`;
const clarity = (title: string, body: string) => `<html><head><title>${title}</title></head><body>${body}</body></html>`;

const pages: Record<string, string> = {
  "clarity-project.info/edr/10000001": clarity('ТОВ "ПРИКЛАД ЛАБС" (ЄДРПОУ 10000001) - перевірка', "Засновник Коваленко Андрій Петрович"),
  "clarity-project.info/edr/42153245": clarity('ТОВ "ЧУЖА" (ЄДРПОУ 42153245) - перевірка', "Директор Петренко Іван Степанович"),
  "youcontrol.com.ua/catalog/company_details/10000001/": '<html><body>ПРИКЛАД ЛАБС Код ЄДРПОУ 10000001 Коваленко Андрій Петрович місто Київ, Прикладна (Шевченківський р-н), будинок **/**</body></html>',
};

const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u.includes("html.duckduckgo.com")) return new Response(ddgHtml);
  for (const [key, html] of Object.entries(pages)) if (u.includes(key)) return new Response(html);
  return new Response("", { status: 404 });
}) as unknown as typeof fetch;

describe("collectRegistryAffiliations", () => {
  it("records the user's company (ПІБ on the page) with ЄДРПОУ, address and district, ignoring a namesake", async () => {
    const affs = await collectRegistryAffiliations(NAME, fakeFetch);
    expect(affs).toHaveLength(1);
    expect(affs[0]).toMatchObject({ edrpou: "10000001", role: "засновник" });
    expect(affs[0]!.company).toContain("ПРИКЛАД ЛАБС");
    expect(affs[0]!.address).toContain("Прикладна");
    expect(affs[0]!.district).toMatch(/Шевченківськ/);
    expect(affs.some((a) => a.edrpou === "42153245")).toBe(false); // namesake's company excluded
  });

  it("returns nothing without a full ПІБ (patronymic needed to exclude namesakes)", async () => {
    const affs = await collectRegistryAffiliations("Коваленко Андрій", fakeFetch);
    expect(affs).toEqual([]);
  });

  it("recovers from a DuckDuckGo 202 throttle by backing off and retrying", async () => {
    let ddgHits = 0;
    const flaky = (async (url: string) => {
      const u = String(url);
      if (u.includes("duckduckgo.com")) {
        ddgHits++;
        if (ddgHits === 1) return new Response("anomaly", { status: 202 }); // first attempt throttled
        return new Response(ddgHtml);
      }
      for (const [key, html] of Object.entries(pages)) if (u.includes(key)) return new Response(html);
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const affs = await collectRegistryAffiliations(NAME, flaky);
    expect(ddgHits).toBeGreaterThan(1);
    expect(affs[0]?.edrpou).toBe("10000001");
  });

  it("uses the Brave API when BRAVE_SEARCH_API_KEY is set (no DuckDuckGo call)", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "test-key";
    try {
      let usedDdg = false;
      const brave = (async (url: string) => {
        const u = String(url);
        if (u.includes("duckduckgo.com")) usedDdg = true;
        if (u.includes("api.search.brave.com")) return new Response(JSON.stringify({ web: { results: [{ url: "https://opendatabot.ua/c/10000001" }] } }), { headers: { "content-type": "application/json" } });
        for (const [key, html] of Object.entries(pages)) if (u.includes(key)) return new Response(html);
        return new Response("", { status: 404 });
      }) as unknown as typeof fetch;
      const affs = await collectRegistryAffiliations(NAME, brave);
      expect(affs[0]?.edrpou).toBe("10000001");
      expect(usedDdg).toBe(false);
    } finally {
      delete process.env.BRAVE_SEARCH_API_KEY;
    }
  });
});
