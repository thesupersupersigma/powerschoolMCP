import type { PsClient } from "./client.js";
import { parseScoresPage, type ScoresPage } from "./parsers/scores.js";
import type { ScoreLink } from "./parsers/home.js";

export interface SectionInfo {
  sectionId: string;
  studentDcid: string | null;
}

const TTL_MS = 12 * 60 * 60_000;

/** frn -> section id. The id is not derivable from the frn, so scores.html is loaded once per class and cached for the term. */
export class SectionMap {
  private readonly map = new Map<string, { at: number; info: SectionInfo }>();
  private readonly inflight = new Map<string, Promise<SectionInfo>>();

  constructor(private readonly client: PsClient, private readonly ttlMs = TTL_MS) {}

  async get(link: ScoreLink): Promise<SectionInfo> {
    const hit = this.map.get(link.frn);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.info;
    const pending = this.inflight.get(link.frn);
    if (pending) return pending;
    const p = this.load(link).finally(() => this.inflight.delete(link.frn));
    this.inflight.set(link.frn, p);
    return p;
  }

  private async load(link: ScoreLink): Promise<SectionInfo> {
    const html = await this.client.getHtml(`/guardian/${link.href.replace(/^\/?(guardian\/)?/, "")}`);
    const page: ScoresPage = parseScoresPage(html);
    if (!page.sectionId) throw new Error("Could not find the section id on the scores page (PowerSchool markup may have changed)");
    const info = { sectionId: page.sectionId, studentDcid: page.studentDcid };
    this.map.set(link.frn, { at: Date.now(), info });
    return info;
  }

  clear(): void {
    this.map.clear();
  }
}
