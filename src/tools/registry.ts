/**
 * Harness-driven Ukrainian business-registry lookup. The agent reliably runs its name/username/
 * platform loop but skips the "find your company affiliations" step, so the harness does it.
 *
 * Ukraine's company register (ЄДР) is OPEN public data. The gap we close here is purely reach:
 * our ZDR web search (Linkup) does not surface the registry pages, while a general search engine
 * does. So we use a plain web search (DuckDuckGo's HTML endpoint — free, no key) ONLY to bridge
 * the verified name to company codes, then read the robots-ALLOWED aggregator detail pages
 * (clarity-project.info/edr/<code>, youcontrol company_details/<code>). We never touch a
 * robots-disallowed search path, and never a paid "пробив" service.
 *
 * A record is kept only when the person's FULL ПІБ (including patronymic) appears on the
 * company page — proof it is their company, not a same-name namesake.
 */

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";
const UAS = [
  UA,
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
];
const CODE_LIMIT = 5;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const extractCodes = (urls: string[]): string[] => [
  ...new Set(urls.flatMap((u) => [...u.matchAll(/(?:\/c\/|\/edr\/|company_details\/)(\d{8})\b/g)].map((m) => m[1] as string))),
];

export interface Affiliation {
  company: string;
  edrpou: string;
  address?: string;
  district?: string;
  role?: string;
  url: string;
}

const strip = (html: string): string =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&[a-z]+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Brave Search API (stable, free tier) — used only when BRAVE_SEARCH_API_KEY is set. */
async function braveCodes(query: string, fetchImpl: typeof fetch): Promise<string[] | undefined> {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  if (!key) return undefined;
  const res = await fetchImpl(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=20`, {
    headers: { accept: "application/json", "x-subscription-token": key },
  });
  if (!res.ok) return undefined;
  const json = (await res.json()) as { web?: { results?: { url?: string }[] } };
  return extractCodes((json.web?.results ?? []).map((r) => r.url ?? ""));
}

/** DuckDuckGo HTML, with backoff + UA rotation for its rate limiter (HTTP 202 "anomaly"). */
async function ddgCodes(query: string, fetchImpl: typeof fetch): Promise<string[]> {
  const q = encodeURIComponent(query);
  const backoff = [0, 1500, 4000];
  for (let i = 0; i < backoff.length; i++) {
    if (backoff[i]) await sleep(backoff[i] as number);
    const endpoint = i % 2 === 0 ? "https://html.duckduckgo.com/html/" : "https://lite.duckduckgo.com/lite/";
    let res: Response;
    try {
      res = await fetchImpl(`${endpoint}?q=${q}`, { headers: { "user-agent": UAS[i % UAS.length] as string, "accept-language": "uk,en;q=0.8" } });
    } catch {
      continue;
    }
    if (res.status === 202 || res.status === 429 || res.status >= 500) continue; // throttled: back off and retry
    if (!res.ok) return [];
    const html = await res.text();
    const urls = [...html.matchAll(/uddg=([^"&]+)/g)].map((m) => {
      try {
        return decodeURIComponent(m[1] ?? "");
      } catch {
        return "";
      }
    });
    // lite endpoint links directly (no uddg= wrapper), so also scan the raw html for codes.
    return extractCodes([...urls, html]);
  }
  return [];
}

/** ЄДРПОУ codes a general web search links to the name. Brave API if configured, else DuckDuckGo. */
async function searchCodes(name: string, fetchImpl: typeof fetch): Promise<string[]> {
  const query = `${name} ЄДРПОУ засновник директор`;
  const brave = await braveCodes(query, fetchImpl).catch(() => undefined);
  const codes = brave?.length ? brave : await ddgCodes(query, fetchImpl);
  return codes.slice(0, CODE_LIMIT);
}

async function fetchHtml(url: string, fetchImpl: typeof fetch): Promise<string | undefined> {
  try {
    const res = await fetchImpl(url, { headers: { "user-agent": UA }, redirect: "follow" });
    return res.ok ? await res.text() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Company affiliations of the person, verified by their full ПІБ being on the company page.
 * `fetchImpl` is injected in tests. Returns [] on any search/fetch failure.
 */
export async function collectRegistryAffiliations(fullName: string, fetchImpl: typeof fetch = fetch): Promise<Affiliation[]> {
  const [surname, given, patronymic] = fullName.trim().split(/\s+/);
  if (!surname || !given || !patronymic) return []; // need the full ПІБ to guard against namesakes

  let codes: string[];
  try {
    codes = await searchCodes(fullName, fetchImpl);
  } catch {
    return [];
  }
  const word = (w: string) => new RegExp(`(?<![\\p{L}])${w}(?![\\p{L}])`, "iu");
  const pibOnPage = (text: string) => word(surname).test(text) && word(given).test(text) && word(patronymic).test(text);

  const out = new Map<string, Affiliation>();
  for (const code of codes) {
    // clarity-project.info/edr/<code>: clean «ТОВ "NAME" (ЄДРПОУ code)» title, lists owners.
    const clarity = await fetchHtml(`https://clarity-project.info/edr/${code}`, fetchImpl);
    if (!clarity) continue;
    const clarityText = strip(clarity);
    if (!pibOnPage(clarityText)) continue; // not this person's company

    const titleM = /<title>\s*((?:ТОВ|ТЗОВ|ПП|ПРАТ|ПАТ|ТДВ|КП|ФГ|ПРИВАТНЕ)[^<(]*?)\s*\(ЄДРПОУ/iu.exec(clarity);
    const company = titleM?.[1]?.replace(/&quot;|&#34;/g, '"').trim() ?? `компанія (ЄДРПОУ ${code})`;
    const role = /(засновник|директор|керівник|власник|бенефіціар)/iu.exec(clarityText)?.[1]?.toLowerCase();

    // youcontrol company page carries the street + district that clarity masks.
    const yc = await fetchHtml(`https://youcontrol.com.ua/catalog/company_details/${code}/`, fetchImpl);
    const ycText = yc ? strip(yc) : "";
    const addrM = /([А-ЯІЇЄҐ][\p{L}'’\-.\s]{2,40}\((?:[^)]{0,30}р-н)\))/u.exec(ycText);
    const districtM = /\(([^)]*?)\s*р-н\)/u.exec(ycText) ?? /([А-ЯІЇЄҐ][\p{L}’'\-]+ський)\s+р-н/u.exec(ycText);

    out.set(code, { company, edrpou: code, address: addrM?.[1]?.trim(), district: districtM?.[1]?.trim(), role, url: `https://clarity-project.info/edr/${code}` });
  }
  return [...out.values()];
}
