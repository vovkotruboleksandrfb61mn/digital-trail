/**
 * `username_scan`: which sites have an account with this username (Maigret, open source).
 * Recursion is off: Maigret must not follow identifiers it extracts on its own, because only
 * the agent's gated lead mechanism may widen a scan. No anti-bot bypasses or proxies.
 */

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

export const MAIGRET_VERSION = "0.6.6";
export const MAIGRET_ARGS = ["--top-sites", "500", "--timeout", "8", "--no-recursion", "--no-progressbar", "--no-color", "-J", "simple"];

interface MaigretSite {
  url_user?: string;
  status?: { status?: string; ids?: Record<string, unknown> };
}

/** Runs Maigret with the given arguments and returns the parsed JSON report. */
export type MaigretRunner = (args: string[]) => Promise<Record<string, MaigretSite>>;

const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/;

const params = Type.Object({ username: Type.String({ description: "A verified username of the user or a registered lead." }) });

export function usernameScanTool(run: MaigretRunner = runMaigret): AgentTool<typeof params, { urls: string[] }> {
  return {
    name: "username_scan",
    label: "Username scan",
    description:
      "Check ~500 popular sites for accounts with this username. Results are candidates, not confirmed: " +
      "open a page before recording it as the user's.",
    parameters: params,
    execute: async (_id, { username }) => {
      if (!USERNAME.test(username)) throw new Error(`invalid username: ${username}`);
      const report = await run([username, ...MAIGRET_ARGS]);
      const urls: string[] = [];
      const lines: string[] = [];
      for (const [site, v] of Object.entries(report)) {
        if (v.status?.status !== "Claimed" || !v.url_user) continue;
        urls.push(v.url_user);
        const ids = Object.entries(v.status.ids ?? {})
          .filter(([k, val]) => !k.startsWith("_") && typeof val === "string" && ["fullname", "username", "bio", "website", "location"].includes(k))
          .map(([k, val]) => `${k}: ${String(val).slice(0, 120)}`);
        lines.push(`${site}: ${v.url_user}${ids.length ? `\n  ${ids.join("; ")}` : ""}`);
      }
      const head = `Accounts named "${username}" (not confirmed as the user's until you open them):`;
      return { content: [{ type: "text", text: lines.length ? `${head}\n${lines.join("\n")}` : `No accounts found for "${username}".` }], details: { urls } };
    },
  };
}

const exec = promisify(execFile);

async function runMaigret(args: string[]): Promise<Record<string, MaigretSite>> {
  const dir = await mkdtemp(join(tmpdir(), "maigret-"));
  try {
    // In the container Maigret is preinstalled (MAIGRET_BIN=maigret); in development uvx fetches the pinned version.
    const [cmd, pre] = process.env.MAIGRET_BIN
      ? [process.env.MAIGRET_BIN, []]
      : ["uvx", ["--python", "3.13", `maigret==${MAIGRET_VERSION}`]];
    await exec(cmd, [...pre, ...args, "-fo", dir], { timeout: 240_000, maxBuffer: 16 * 1024 * 1024 });
    const json = await readFile(join(dir, `report_${args[0]}_simple.json`), "utf8");
    return JSON.parse(json) as Record<string, MaigretSite>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
