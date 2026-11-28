import { describe, expect, it } from "vitest";
import { MAIGRET_ARGS, usernameScanTool } from "../src/tools/usernamescan.js";

const report = {
  GitLab: {
    url_user: "https://gitlab.com/sampleuser",
    status: { status: "Claimed", ids: { fullname: "Сем Коваленко", website: "https://sample.dev" } },
  },
  Habr: { url_user: "https://habr.com/ru/users/sampleuser/", status: { status: "Claimed", ids: {} } },
};

function runner(json: typeof report) {
  const calls: string[][] = [];
  return {
    calls,
    run: async (args: string[]) => {
      calls.push(args);
      return json;
    },
  };
}

describe("username_scan", () => {
  it("runs Maigret without recursion or bypasses and lists claimed accounts with their URLs", async () => {
    const r = runner(report);
    const res = await usernameScanTool(r.run).execute("1", { username: "sampleuser" });
    expect(r.calls[0]).toEqual(expect.arrayContaining(["sampleuser", "--no-recursion"]));
    expect(r.calls[0]).not.toContain("--cloudflare-bypass");
    expect(MAIGRET_ARGS).not.toContain("--proxy");
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("");
    expect(text).toContain("GitLab: https://gitlab.com/sampleuser");
    expect(text).toContain("fullname: Сем Коваленко");
    expect(text).toMatch(/not confirmed/i);
    expect(res.details.urls).toEqual(["https://gitlab.com/sampleuser", "https://habr.com/ru/users/sampleuser/"]);
  });

  it("rejects usernames that could be read as options or paths", async () => {
    const r = runner(report);
    for (const bad of ["--proxy=x", "../etc", "a b", ""]) {
      await expect(usernameScanTool(r.run).execute("1", { username: bad })).rejects.toThrow();
    }
    expect(r.calls).toEqual([]);
  });
});
