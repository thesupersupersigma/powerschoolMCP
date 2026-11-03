export interface Matchable {
  name: string;
  expression: string;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function score(query: string, c: Matchable): number {
  const q = norm(query);
  const n = norm(c.name);
  if (!q) return 0;
  if (q === n) return 100;
  const period = /^(?:period|per|p|pd)?\s*(\d{1,2})(?:\s*\(([a-z-]+)\))?$/i.exec(query.trim());
  if (period) {
    const exp = /^(\d+)(?:\(([A-Za-z-]+)\))?/.exec(c.expression.trim());
    if (exp && exp[1] === period[1] && (!period[2] || period[2].toLowerCase() === (exp[2] ?? "").toLowerCase())) return 95;
  }
  if (n.startsWith(q)) return 85;
  if (n.includes(q)) return 75;
  const qt = q.split(" ");
  const nt = new Set(n.split(" "));
  const hit = qt.filter((t) => nt.has(t) || n.includes(t)).length;
  return Math.round((hit / qt.length) * 60);
}

export interface MatchResult<T> {
  match?: T;
  candidates: T[];
  ambiguous: boolean;
}

export function matchCourse<T extends Matchable>(query: string, courses: T[]): MatchResult<T> {
  const ranked = courses
    .map((c) => ({ c, s: score(query, c) }))
    .filter((x) => x.s >= 40)
    .sort((a, b) => b.s - a.s);
  if (!ranked.length) return { candidates: [], ambiguous: false };
  const top = ranked[0].s;
  const tied = ranked.filter((x) => x.s === top);
  if (tied.length > 1) return { candidates: tied.map((x) => x.c), ambiguous: true };
  return { match: ranked[0].c, candidates: ranked.slice(0, 3).map((x) => x.c), ambiguous: false };
}
