import { TABLE_OF } from "./vendor-policy";

/** The group a proposal belongs to on the approval page: `boxers.height_cm` for a field, `result` for a fight's result, `lists` for ranking lists, else its own kind. Safe for the browser. */
export function groupOf(kind: string, targetKey: string, evidence?: unknown): string {
  // round 235: fights from Wikipedia split by how they are backed, so the ones both fighters' articles tell the same way can be checked and approved together
  if (kind === "fight_added") {
    const e = (typeof evidence === "string" ? (() => { try { return JSON.parse(evidence); } catch { return null; } })() : evidence) as { corroboration?: string } | null | undefined;
    // round 245: the two versions of a fight the fighters' articles tell differently, one of each pair to be picked
    return e?.corroboration === "the two fighters' articles disagree" ? "fight.disputed" : e?.corroboration === "both fighters' articles agree" ? "fight.both_articles" : "fight.one_article";
  }
  // round 238: coming fights from the online schedules, split by whether both schedules tell them
  if (kind === "fight_scheduled") {
    const e = (typeof evidence === "string" ? (() => { try { return JSON.parse(evidence); } catch { return null; } })() : evidence) as { corroboration?: string; spelled?: string[]; newFighter?: unknown } | null | undefined;
    if (e?.newFighter) return "scheduled.new"; // round 242: with a profile for a fighter we held nothing of: always looked at
    return e?.spelled?.length ? "scheduled.spelled" : e?.corroboration === "both schedules" ? "scheduled.both" : "scheduled.one";
  }
  // round 239: fighter pictures, the promoters' labelled ones apart from news pictures (which may show someone else)
  if (kind === "photo_found") {
    const e = (typeof evidence === "string" ? (() => { try { return JSON.parse(evidence); } catch { return null; } })() : evidence) as { kind?: string } | null | undefined;
    return e?.kind === "news" ? "photo.news" : e?.kind === "body" ? "photo.body" : "photo.promoter"; // round 246: the sanctioning bodies' apart
  }
  // round 244: a fighter proposed as a held legend's opponent (not a Hall of Famer or champion himself) apart from the Hall of Famers
  if (kind === "boxer_added") {
    const e = (typeof evidence === "string" ? (() => { try { return JSON.parse(evidence); } catch { return null; } })() : evidence) as { corroboration?: string } | null | undefined;
    return e?.corroboration?.includes("named as an opponent") ? "boxer_added.opponent" : "boxer_added";
  }
  if (kind === "field_change") { const [type, , column] = targetKey.split("|"); return `${TABLE_OF[type] ?? type}.${column}`; }
  if (kind === "result_change") return "result";
  if (kind === "list_change") return "lists";
  return kind;
}
