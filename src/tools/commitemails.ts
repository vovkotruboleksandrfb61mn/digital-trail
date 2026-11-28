/**
 * `commit_emails`: the email addresses a person's OWN public git commits expose. Developers
 * routinely leak a personal email in the Author field of commits they push; this surfaces it
 * so they can scrub it (git rebase / GitHub "keep my email private"). Scoped to commits the
 * queried account itself pushed — we never report a co-author's or other contributor's email.
 */

const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/;

interface GithubPushEvent {
  type?: string;
  actor?: { login?: string };
  repo?: { name?: string };
  payload?: { commits?: { sha?: string; author?: { name?: string; email?: string } }[] };
}

interface GithubRepo {
  full_name?: string;
  fork?: boolean;
}

interface GithubCommit {
  sha?: string;
  html_url?: string;
  author?: { login?: string } | null;
  commit?: { author?: { name?: string; email?: string } };
}

const GH = { accept: "application/vnd.github+json", "user-agent": "tsyfrovyi-slid" };
const REPO_LIMIT = 12;

export interface CommitEmail {
  email: string;
  names: string[];
  url: string;
}

/**
 * The email addresses in a GitHub account's OWN public commits (repo history + recent pushes).
 * Shared by the commit_emails tool and the harness auto-invocation. Scoped to the account's own
 * commits via the `author` filter and the push-event actor; never a co-author's address.
 */
export async function collectCommitEmails(username: string, fetchImpl: typeof fetch = fetch): Promise<CommitEmail[]> {
  if (!USERNAME.test(username)) throw new Error(`invalid username: ${username}`);
  const token = process.env.GITHUB_TOKEN;
  const headers = token ? { ...GH, authorization: `Bearer ${token}` } : GH;
  const getJson = async (url: string) => {
    const res = await fetchImpl(url, { headers });
    return res.ok ? ((await res.json()) as unknown) : undefined;
  };
  const login = username.toLowerCase();
  const found = new Map<string, { names: Set<string>; url: string }>();
  const add = (email: string | undefined, name: string | undefined, url: string) => {
    const e = email?.trim().toLowerCase();
    if (!e || !e.includes("@")) return;
    const entry = found.get(e) ?? { names: new Set<string>(), url };
    if (name) entry.names.add(name);
    found.set(e, entry);
  };

  const repos = (await getJson(`https://api.github.com/users/${username}/repos?per_page=100&sort=pushed&type=owner`)) as GithubRepo[] | undefined;
  const names = (Array.isArray(repos) ? repos : [])
    .filter((r) => !r.fork && r.full_name)
    .slice(0, REPO_LIMIT)
    .map((r) => r.full_name as string);
  for (const full of names) {
    const commits = (await getJson(`https://api.github.com/repos/${full}/commits?author=${username}&per_page=10`)) as GithubCommit[] | undefined;
    for (const c of Array.isArray(commits) ? commits : []) {
      if (c.author && c.author.login && c.author.login.toLowerCase() !== login) continue;
      add(c.commit?.author?.email, c.commit?.author?.name, c.html_url ?? `https://github.com/${full}`);
    }
  }

  const events = (await getJson(`https://api.github.com/users/${username}/events/public?per_page=90`)) as GithubPushEvent[] | undefined;
  for (const e of Array.isArray(events) ? events : []) {
    if (e.type !== "PushEvent" || e.actor?.login?.toLowerCase() !== login) continue;
    for (const c of e.payload?.commits ?? [])
      add(c.author?.email, c.author?.name, e.repo?.name && c.sha ? `https://github.com/${e.repo.name}/commit/${c.sha}` : `https://github.com/${username}`);
  }

  return [...found.entries()].map(([email, { names: ns, url }]) => ({ email, names: [...ns], url }));
}

