// GitHub contributions through the GraphQL API. Needs a fine-grained personal access token with no
// extra permissions (public contribution data). The token is never logged or sent to the Car Thing.

export interface GithubData {
  configured: boolean;
  user: string;
  weeks: number[][]; // up to 53 weeks × 7 days of contribution counts, oldest first
  total: number;
  streak: number; // current streak (days)
  longest: number;
  bestDay: number;
  thisWeek: number;
  lastWeek: number;
  split: { commits: number; prs: number; reviews: number; issues: number };
  topRepos: { name: string; commits: number }[];
  error?: string;
  at: number;
}

const QUERY = `query($login: String!) {
  user(login: $login) {
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      contributionCalendar { totalContributions weeks { contributionDays { contributionCount date } } }
      commitContributionsByRepository(maxRepositories: 5) { repository { nameWithOwner } contributions { totalCount } }
    }
  }
}`;

export function streaks(days: number[]): { current: number; longest: number } {
  let longest = 0;
  let run = 0;
  for (const d of days) {
    run = d > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  // Today may have no contributions yet without breaking the streak.
  let current = 0;
  let i = days.length - 1;
  if (i >= 0 && days[i] === 0) i--;
  while (i >= 0 && days[i] > 0) {
    current++;
    i--;
  }
  return { current, longest };
}

export async function fetchGithub(user: string, token: string): Promise<GithubData> {
  const empty: GithubData = {
    configured: !!(user && token),
    user,
    weeks: [],
    total: 0,
    streak: 0,
    longest: 0,
    bestDay: 0,
    thisWeek: 0,
    lastWeek: 0,
    split: { commits: 0, prs: 0, reviews: 0, issues: 0 },
    topRepos: [],
    at: Date.now(),
  };
  if (!user || !token) return empty;
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "sidecar-desk-display" },
    body: JSON.stringify({ query: QUERY, variables: { login: user } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) return { ...empty, error: "GitHub token rejected" };
  if (!res.ok) return { ...empty, error: `GitHub HTTP ${res.status}` };
  const j: any = await res.json();
  const c = j?.data?.user?.contributionsCollection;
  if (!c) return { ...empty, error: j?.errors?.[0]?.message || "No data for that user" };
  const weeks: number[][] = c.contributionCalendar.weeks.map((w: any) => w.contributionDays.map((d: any) => d.contributionCount));
  const days = weeks.flat();
  const { current, longest } = streaks(days);
  const lastWeekArr = weeks.length > 1 ? weeks[weeks.length - 2] : [];
  return {
    ...empty,
    weeks,
    total: c.contributionCalendar.totalContributions,
    streak: current,
    longest,
    bestDay: days.length ? Math.max(...days) : 0,
    thisWeek: (weeks[weeks.length - 1] || []).reduce((a, b) => a + b, 0),
    lastWeek: lastWeekArr.reduce((a, b) => a + b, 0),
    split: {
      commits: c.totalCommitContributions,
      prs: c.totalPullRequestContributions,
      reviews: c.totalPullRequestReviewContributions,
      issues: c.totalIssueContributions,
    },
    topRepos: (c.commitContributionsByRepository || []).map((r: any) => ({
      name: String(r.repository.nameWithOwner).split("/").pop(),
      commits: r.contributions.totalCount,
    })),
  };
}
