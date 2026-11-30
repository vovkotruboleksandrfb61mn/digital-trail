/**
 * Identifiers the user has proven they own. Every agent action must be traceable to one of
 * these (or to a lead found on a page already confirmed as the user's, see gates.ts).
 */

export type IdentifierKind = "phone" | "email" | "username" | "name" | "wallet";

export type VerificationMethod =
  | "telegram_contact" // phone shared via request_contact, user_id matched
  | "telegram_account" // the sender's own Telegram username
  | "email_otp"
  | "bio_code" // one-time code placed in the profile bio
  | "kep" // qualified e-signature; name taken from the certificate
  | "wallet_signature" // EIP-191 signature of a one-time challenge
  | "self_declared" // entered by the user about themselves (self-audit; taken as given, no proof)
  | "dev_self"; // the author's own identifiers in local development only

const METHODS: ReadonlySet<string> = new Set([
  "telegram_contact",
  "telegram_account",
  "email_otp",
  "bio_code",
  "kep",
  "wallet_signature",
  "self_declared",
  "dev_self",
]);

export interface VerifiedIdentifier {
  kind: IdentifierKind;
  value: string;
  method: VerificationMethod;
  platform?: string;
}

export class Identity {
  readonly identifiers: readonly VerifiedIdentifier[];

  constructor(identifiers: VerifiedIdentifier[]) {
    this.identifiers = identifiers.filter((i) => METHODS.has(i.method));
  }

  /** The first verified identifier that occurs in `text`, if any. */
  match(text: string): VerifiedIdentifier | undefined {
    return this.identifiers.find((i) => occursIn(i, text));
  }

  has(kind: IdentifierKind, value: string): boolean {
    return this.identifiers.some((i) => i.kind === kind && occursIn(i, value));
  }
}

function occursIn(id: VerifiedIdentifier, text: string): boolean {
  switch (id.kind) {
    case "phone":
      return phoneCore(id.value) !== "" && text.replace(/\D/g, "").includes(phoneCore(id.value));
    case "email":
    case "wallet":
      return text.toLowerCase().includes(id.value.toLowerCase());
    case "username":
      return wordRegex(id.value).test(text);
    case "name":
      return nameVariants(id.value).some(([surname, given]) =>
        [surname, given].every((part) => wordRegex(part).test(text)),
      );
  }
}

/** Ukrainian numbers: the 9 digits after the 0 / +380 prefix. */
function phoneCore(phone: string): string {
  return phone.replace(/\D/g, "").slice(-9);
}

function wordRegex(word: string): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "iu");
}

/** [surname, first name] in Cyrillic and in official Latin transliteration. */
function nameVariants(fullName: string): [string, string][] {
  const [surname, given] = fullName.trim().split(/\s+/);
  if (!surname || !given) return [];
  return [
    [surname, given],
    [transliterate(surname), transliterate(given)],
  ];
}

// Cabinet of Ministers resolution No. 55 (2010).
const LATIN: Record<string, [string, string]> = {
  // letter: [at word start, elsewhere]
  а: ["a", "a"], б: ["b", "b"], в: ["v", "v"], г: ["h", "h"], ґ: ["g", "g"], д: ["d", "d"],
  е: ["e", "e"], є: ["ye", "ie"], ж: ["zh", "zh"], з: ["z", "z"], и: ["y", "y"], і: ["i", "i"],
  ї: ["yi", "i"], й: ["y", "i"], к: ["k", "k"], л: ["l", "l"], м: ["m", "m"], н: ["n", "n"],
  о: ["o", "o"], п: ["p", "p"], р: ["r", "r"], с: ["s", "s"], т: ["t", "t"], у: ["u", "u"],
  ф: ["f", "f"], х: ["kh", "kh"], ц: ["ts", "ts"], ч: ["ch", "ch"], ш: ["sh", "sh"],
  щ: ["shch", "shch"], ь: ["", ""], ю: ["yu", "iu"], я: ["ya", "ia"], "'": ["", ""], "’": ["", ""],
};

export function transliterate(text: string): string {
  let out = "";
  const chars = [...text];
  chars.forEach((ch, i) => {
    const lower = ch.toLowerCase();
    const atStart = i === 0 || !/\p{L}/u.test(chars[i - 1] ?? "");
    let latin: string;
    if (lower === "г" && chars[i - 1]?.toLowerCase() === "з") latin = "gh";
    else if (lower in LATIN) latin = LATIN[lower]![atStart ? 0 : 1];
    else latin = ch;
    out += ch !== lower && latin ? latin[0]!.toUpperCase() + latin.slice(1) : latin;
  });
  return out;
}
