/**
 * Country profiles for the scan prompt. A profile customises the parts of the
 * system prompt that are jurisdiction-specific: script handling for name
 * variants, which extra sites to sweep, education/business search terms,
 * business-registry aggregators and the language of the final report.
 *
 * The rest of the method (platform sweep, pivots, recording discipline) is
 * universal and lives in src/prompt.ts.
 */

export interface CountryProfile {
  /** Machine id, e.g. "ua" — selected via DIGITALTRAIL_PROFILE. */
  id: string;
  /** Human label shown in the run header. */
  label: string;
  /** Language the final summary and advice are written in. */
  reportLanguage: string;
  /** Name-variant instruction. Undefined = Latin script only. */
  nameScripts?: string;
  /** Extra sites for the platform sweep (in addition to the universal ones). */
  extraSites: readonly string[];
  /** Education search terms, e.g. ["університет", "навчався", "КНУ"]. */
  educationTerms: readonly string[];
  /** Business/employment search terms, e.g. ["ТОВ", "ФОП", "founder"]. */
  businessTerms: readonly string[];
  /** Registry-aggregator search: undefined = no such records publicly searchable. */
  registrySearch?: {
    /** Term to combine with the person's name, e.g. "ФОП". */
    term: string;
    /** Aggregator sites to search, one web_search per site. */
    sites: readonly string[];
    /** What to record when a record is found, e.g. "date, КВЕД, address". */
    recordFields: string;
  };
  /** Word for the national business identifier, e.g. "ЄДРПОУ" or "company number". */
  companyIdentifierTerm: string;
}

const UA: CountryProfile = {
  id: "ua",
  label: "Ukraine",
  reportLanguage: "Ukrainian",
  nameScripts: "in Cyrillic and in Latin transliteration (given below)",
  extraSites: ["habr.com"],
  educationTerms: ["університет", "навчався", "КНУ"],
  businessTerms: ["ТОВ", "ФОП", "засновник", "директор", "CEO", "founder"],
  registrySearch: {
    term: "ФОП",
    sites: ["opendatabot", "youcontrol"],
    recordFields: "date, КВЕД, address",
  },
  companyIdentifierTerm: "ЄДРПОУ",
};

/** Baseline for any jurisdiction without a dedicated profile yet. */
const GENERIC: CountryProfile = {
  id: "generic",
  label: "International (generic)",
  reportLanguage: "English",
  nameScripts: undefined,
  extraSites: [],
  educationTerms: ["university", "education", "alumni"],
  businessTerms: ["LLC", "Ltd", "founder", "CEO", "director"],
  registrySearch: undefined,
  companyIdentifierTerm: "company number",
};

export const PROFILES: Record<string, CountryProfile> = { ua: UA, generic: GENERIC };

export function getProfile(id: string | undefined | null): CountryProfile {
  const key = (id ?? "ua").trim().toLowerCase();
  return PROFILES[key] ?? UA;
}
