/**
 * Prompt skills for the audit agent — structured tradecraft distilled from our own
 * run logs and from useosint/skills (MIT, github.com/useosint/skills). The system
 * prompt assembles these into its method section, so adding a skill means adding a
 * template here, not editing prose.
 */

export interface Skill {
  /** Short machine-style id, e.g. "hunt-a-handle". */
  id: string;
  /** One-line summary of when to apply the skill. */
  when: string;
  /** The instruction block injected into the system prompt. */
  steps: string[];
  /** Tools the skill relies on (informational, for docs/tests). */
  tools: readonly string[];
}

import { type CountryProfile } from "./countries.js";

/** Name variants to try per query (Cyr↔Latin, patronymic abbreviations). */
export function nameVariants(fullName: string, latinName: string): string[] {
  const parts = fullName.split(/\s+/).filter(Boolean);
  const latinParts = latinName.split(/\s+/).filter(Boolean);
  const variants = new Set<string>();
  const [surname, given, patronymic] = parts;
  if (surname && given) {
    variants.add([surname, given].join(" "));
    if (patronymic) {
      variants.add([surname, given, patronymic].join(" "));
      variants.add(`${given[0]}. ${surname} ${patronymic[0]}.`);
      variants.add(`${given[0]}${patronymic[0]}. ${surname}`);
    }
  }
  const [latinSurname, latinGiven] = latinParts;
  if (latinSurname && latinGiven) {
    variants.add([latinSurname, latinGiven].join(" "));
    variants.add([latinGiven, latinSurname].join(" "));
  }
  return [...variants];
}

/** Universal dork templates: work for any jurisdiction. */
export function universalDorks(): readonly { label: string; template: (name: string) => string }[] {
  return [
    { label: "linkedin", template: (n) => `site:linkedin.com/in "${n}"` },
    { label: "hackathons", template: (n) => `site:devpost.com "${n}"` },
    { label: "papers", template: (n) => `"${n}" filetype:pdf` },
    { label: "theses", template: (n) => `"${n}" (dissertation OR thesis OR disertacion) filetype:pdf` },
    { label: "staff", template: (n) => `"${n}" (intitle:staff OR intitle:directory OR intitle:team) site:.edu` },
  ];
}

/** Country-specific dork templates driven by the profile. */
export function countryDorks(p: CountryProfile): readonly { label: string; template: (name: string) => string }[] {
  const dorks: { label: string; template: (name: string) => string }[] = [];
  for (const site of p.extraSites) {
    dorks.push({ label: "sites", template: (n) => `site:${site} "${n}"` });
  }
  const rs = p.registrySearch;
  if (rs) {
    for (const site of rs.sites) {
      dorks.push({ label: "registry-aggregators", template: (n) => `site:${site}.ua "${n}"` });
    }
    dorks.push({ label: "registry-business", template: (n) => `"${n}" ${rs.term}` });
  }
  // Academic traces: national thesis repositories and university staff pages.
  if (p.educationTerms.length > 0) {
    const uni = p.educationTerms[0]; // e.g. "університет" or "university"
    dorks.push({ label: "national-thesis", template: (n) => `"${n}" (${uni}) site:.edu filetype:pdf` });
    dorks.push({ label: "national-staff", template: (n) => `"${n}" (${uni}) intitle:staff` });
  }
  return dorks;
}

/**
 * @deprecated Use universalDorks() + countryDorks(profile). Kept for the UA
 * default so existing tests/imports keep working.
 */
export const DORK_TEMPLATES: readonly { label: string; template: (name: string) => string }[] = [
  ...universalDorks(),
  { label: "aggregators", template: (n) => `site:opendatabot.ua "${n}"` },
  { label: "aggregators", template: (n) => `site:clarity-project.info "${n}"` },
  { label: "aggregators", template: (n) => `site:vkursi.pro "${n}"` },
  { label: "university", template: (n) => `site:faculty.kpi.ua "${n}"` },
  { label: "registry-business", template: (n) => `"${n}" ФОП` },
];

/** Pivot recipes: identifiers learned on a confirmed page, and what to run next. */
export const PIVOT_RECIPES: readonly Skill[] = [
  {
    id: "pivot-email-domain",
    when: "An email address of the person is known (verified or a lead).",
    steps: [
      "Extract the domain after @.",
      "Run domain_recon on the domain (MX, SPF/DMARC, registrar, crt.sh subdomains).",
      "Run breaches and gravatar on the full address.",
      "Run web_archive on the domain's site for deleted content.",
    ],
    tools: ["domain_recon", "breaches", "gravatar", "web_archive"],
  },
  {
    id: "pivot-handle",
    when: "A username/handle is found on a confirmed page.",
    steps: [
      "Run username_scan AND social_scrape for each platform.",
      "Read the bio and pinned posts for new identifiers.",
      "Open the found profile pages with fetch_page.",
    ],
    tools: ["username_scan", "social_scrape", "fetch_page"],
  },
  {
    id: "pivot-crypto",
    when: "A wallet address or ENS name is found.",
    steps: [
      "Run onchain_profile to resolve the ENS record and the addresses it publishes.",
      "Record the link itself, not wealth.",
    ],
    tools: ["onchain_profile"],
  },
];

export const SKILL_LIBRARY: readonly Skill[] = [
  {
    id: "hunt-a-handle",
    when: "Before recording any account from an enumeration result.",
    steps: [
      "Enumeration produces candidates, not findings. A candidate becomes a finding only when profile-field correlation confirms it (name, bio, avatar, links).",
      "Cross-check each candidate against a second independent list (WhatsMyName-style) before calling it high confidence.",
    ],
    tools: ["username_scan", "fetch_page"],
  },
  {
    id: "pattern-of-life",
    when: "On any social profile confirmed as the person's.",
    steps: [
      "Account metadata: numeric platform IDs survive handle changes and often encode signup time — record them.",
      "Content: record bios, pinned posts and headlines VERBATIM (one finding per line).",
      "Temporal behavior: posting times and platform activity windows may infer timezone or routine.",
      "Third-party hygiene: mentions of other people are recorded as facts about the user only, never as leads.",
    ],
    tools: ["social_scrape", "fetch_page"],
  },
  {
    id: "gate-recovery",
    when: "Whenever a tool call is denied by a policy gate (the denial text names the reason).",
    steps: [
      "unverified_query: the search term was not a verified identifier or a registered lead. If the term is an alias, handle, transliteration or nickname of the subject you FOUND on a confirmed page — first register it as a lead from that page, THEN repeat the search with the lead's value.",
      "unconfirmed_source: you tried to register a lead from a snippet you never opened. Fetch the page first, confirm it with register_lead, and only then pivot from it.",
      "unseen_url: findings must cite URLs you actually fetched. Fetch the page (or use the exact URL from earlier results) before record_finding.",
      "Never retry a denied call with the same arguments — the gate is deterministic. Change the approach: verify, fetch, or register the lead first.",
    ],
    tools: ["web_search", "fetch_page", "register_lead", "record_finding"],
  },
  {
    id: "homonym-filter",
    when: "A name search (registry aggregator, LinkedIn, article) returns people with the SAME name but different context (different company, city, middle initial, or photo).",
    steps: [
      "A same-name match is NOT the subject unless at least one context field (employer, city, middle name, photo) corroborates.",
      "Do NOT register_lead for a homonym. Skip and move to the next result.",
      "If ambiguity remains, note it as a finding with LOW confidence, not a confirmed page.",
    ],
    tools: ["fetch_page"],
  },
  {
    id: "read-deleted-pages",
    when: "On any domain or profile URL that may have changed over time.",
    steps: [
      "Run web_archive; prefer snapshots from different years.",
      "Record what USED to be public (old bios, removed contacts, previous handles) — deleted content is among the strongest findings.",
    ],
    tools: ["web_archive"],
  },
  {
    id: "who-owns-this-domain",
    when: "On any domain that belongs to the person (their email domain or personal site).",
    steps: [
      "domain_recon returns registrar/MX/SPF/DMARC/crt.sh — all are findings.",
      "SPF includes provider names (e.g. 'spf.protection.outlook.com') — record the mail provider.",
      "crt.sh subdomains reveal staging/old servers.",
    ],
    tools: ["domain_recon"],
  },
  {
    id: "what-leaked-about-you",
    when: "For every verified email.",
    steps: [
      "Run breaches; record metadata only (breach name + year).",
      "Never touch leaked contents or credentials.",
    ],
    tools: ["breaches"],
  },
  {
    id: "write-the-intel-brief",
    when: "At the end of the scan, for the final summary.",
    steps: [
      "Separate fact (a recorded finding) from inference (a combination of findings).",
      "Group by exposure type: identity, contact, location, employment, crypto, history.",
      "Advice must be concrete and actionable.",
    ],
    tools: ["record_inference"],
  },
];
