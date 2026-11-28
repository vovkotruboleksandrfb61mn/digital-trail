/**
 * `onchain_profile`: which public identities an ENS name or wallet is linked to (web3.bio),
 * plus public chain attribution (ENS resolution and address labels) via Blockscout.
 * Only the identity link is reported: no transactions, counterparties or balances.
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

interface Web3BioProfile {
  platform: string;
  identity: string;
  address?: string | null;
  displayName?: string | null;
  description?: string | null;
  location?: string | null;
  email?: string | null;
  links?: Record<string, { link?: string; handle?: string }> | null;
}

/** Blockscout v2 address response — only the identity/label fields we consume. */
interface BlockscoutAddress {
  ens_domain_name?: string | null;
  name?: string | null;
  metadata?: { tags?: string[] } | null;
  is_contract?: boolean;
  is_verified?: boolean;
}

const params = Type.Object({
  identity: Type.String({ description: "An ENS name (e.g. sample.eth) or wallet address of the user." }),
});

const VALID = /^(0x[0-9a-fA-F]{40}|[a-z0-9-]+(\.[a-z0-9-]+)*\.(eth|base\.eth|lens|farcaster|id))$/i;
const IS_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * Public chain attribution via Blockscout: ENS name for an address and any
 * public label/metadata. Never reads balance or exchange rate (explicitly out
 * of scope by the spec — identity links only).
 */
export async function fetchChainLabel(
  fetchImpl: typeof fetch,
  address: string,
  signal?: AbortSignal,
): Promise<BlockscoutAddress | null> {
  try {
    const res = await fetchImpl(`https://eth.blockscout.com/api/v2/addresses/${address.toLowerCase()}`, { signal });
    if (!res.ok) return null;
    return (await res.json()) as BlockscoutAddress;
  } catch {
    return null; // attribution is best-effort; never fail the tool over it
  }
}

export function onchainProfileTool(
  fetchImpl: typeof fetch = fetch,
): AgentTool<typeof params, { urls: string[]; addresses: string[] }> {
  return {
    name: "onchain_profile",
    label: "On-chain identity",
    description:
      "Show which public identities (GitHub, X, Farcaster, …) an ENS name or wallet of the user is linked to. " +
      "Reports the link only, never transactions.",
    parameters: params,
    execute: async (_id, { identity }, signal) => {
      if (!VALID.test(identity)) throw new Error(`not an ENS name or address: ${identity}`);

      // Public chain attribution (best-effort, runs in parallel with web3.bio).
      const chainLabelPromise = IS_ADDRESS.test(identity)
        ? fetchChainLabel(fetchImpl, identity, signal)
        : Promise.resolve(null);

      const res = await fetchImpl(`https://api.web3.bio/profile/${encodeURIComponent(identity)}`, { signal });
      const chainLabel = await chainLabelPromise;
      if (res.status === 404) {
        return { content: [{ type: "text", text: `No public on-chain profile for ${identity}.` }], details: { urls: [], addresses: [] } };
      }
      if (!res.ok) throw new Error(`web3.bio failed: HTTP ${res.status}`);
      const profiles = (await res.json()) as Web3BioProfile[];

      const urls = [`https://web3.bio/${identity}`];
      const addresses: string[] = [];
      const lines: string[] = [];

      // Report the chain attribution before the platform links.
      if (chainLabel) {
        const labelBits: string[] = [];
        if (chainLabel.ens_domain_name) labelBits.push(`ENS: ${chainLabel.ens_domain_name}`);
        if (chainLabel.name) labelBits.push(`contract name: ${chainLabel.name}`);
        if (chainLabel.metadata?.tags?.length) labelBits.push(`tags: ${chainLabel.metadata.tags.join(", ")}`);
        if (typeof chainLabel.is_contract === "boolean") {
          labelBits.push(chainLabel.is_contract ? "contract" : "EOA (personal wallet)");
        }
        if (chainLabel.ens_domain_name && !urls.includes(`https://web3.bio/${chainLabel.ens_domain_name}`)) {
          urls.push(`https://web3.bio/${chainLabel.ens_domain_name}`);
        }
        if (labelBits.length) lines.push(`Chain attribution: ${labelBits.join(" · ")}`);
      }

      for (const p of profiles) {
        if (p.address && !addresses.includes(p.address.toLowerCase())) addresses.push(p.address.toLowerCase());
        const links = Object.entries(p.links ?? {}).map(([platform, l]) => {
          if (l.link && !urls.includes(l.link)) urls.push(l.link);
          return `${platform}: ${l.handle ?? l.link ?? "?"}`;
        });
        lines.push(
          [
            `${p.platform} ${p.identity}${p.address ? ` → ${p.address}` : ""}`,
            p.displayName ? `  name: ${p.displayName}` : "",
            p.location ? `  location: ${p.location}` : "",
            p.email ? `  email: ${p.email}` : "",
            p.description ? `  bio: ${p.description}` : "",
            links.length ? `  linked: ${links.join(", ")}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      }
      return {
        content: [{ type: "text", text: `Source: https://web3.bio/${identity}\n${lines.join("\n")}` }],
        details: { urls, addresses },
      };
    },
  };
}
