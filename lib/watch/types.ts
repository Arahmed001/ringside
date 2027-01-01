import type { DatabaseSync } from "node:sqlite";
import type { ChampionSource, FetchOptions } from "../importers/wikipedia-champions";

/** One difference between what a source says now and what we hold. Never applied by the watcher: it becomes a pending proposal. */
export interface Change {
  /** "reign_added" | "reign_changed" | "reign_removed" for the champions lists; each source names its own */
  kind: string;
  /** a stable name for the thing, so the same change is the same proposal on the next run */
  targetKey: string;
  /** a short line for the approval screen ("WBC Heavyweight: Tyson Fury, from 2015-11-28") */
  label: string;
  old: Record<string, unknown> | null;
  new: Record<string, unknown> | null;
  /** where it was read: page, revision, the row's own words */
  evidence: Record<string, unknown>;
}

export interface WatchContext {
  main: DatabaseSync;
  /** options for fetching (cache directory, pause between requests, refresh); the same ones the importers take */
  fetch: FetchOptions;
  log: (m: string) => void;
  /** which bodies' lists to read (default: all four); only the champions source uses it */
  championSources?: ChampionSource[];
  /** a share of a page's rows above which a run proposes nothing from that page (default 0.05 and at least 10 changes) */
  floodShare?: number;
  /** at most this many fighters' articles are read (the results source; a pilot reads a few dozen) */
  limit?: number;
  /** round 250: the results source looks only at fights held in the last this many days (the nightly job: last two weeks, with fresh pages) */
  recentDays?: number;
  /** round 243: read only these fighters' articles (their addresses, e.g. muhammad-ali); the history source uses it. One not found is refused by name. */
  boxers?: string[];
  /** round 244: the history source reads every fighter with an article and no fight held (the Hall of Famers and champions added from Wikidata); the
   * boxers source, with `hallOfFame`, proposes the opponents named in every held Hall of Famer's record */
  unrated?: boolean;
  hallOfFame?: boolean;
  /** round 246 (option 1): called between fighters; rests the run so it keeps to its share of the processor (lib/jobs.ts cpuPacer) */
  pace?: () => Promise<void>;
  /** round 246 (option 2): the run so far, every few hundred fighters, stored as proposals at once so a run cut off loses little */
  checkpoint?: (soFar: WatchResult) => void;
  /** how many fighters between two checkpoints (default CHECKPOINT_EVERY in history.ts; tests set a small one) */
  checkpointEvery?: number;
  /** round 246 (option 2): fighters already read by an earlier run of this kind (skipped with --resume), and how to record one read now */
  progress?: { done: Set<number>; mark: (id: number) => void; reset: () => void; /** writes the fighters marked since the last save; called after each save of proposals */ flush?: () => void };
  /** what the vendor's own copy says about a fight (by its `bda-b-…` id), to sort the results proposed into those it agrees with and those it contradicts */
  vendorCheck?: (boutExternalId: string) => { outcome: string | null; status: string | null } | undefined;
}

export interface WatchResult {
  changes: Change[];
  /** the prefixes of target keys this run read successfully: only pending proposals inside them can be found to have gone away */
  scope: string[];
  /** places not proposed from, and why (a page that changed shape, one that read as empty, nothing held yet) */
  refused: { scope: string; reason: string }[];
  /** a pending proposal this says is no longer true even though its place was not read this run (a fight that has got a result meanwhile) */
  retire?: (targetKey: string) => boolean;
  /** how many rows were compared */
  compared: number;
}

/** What applying one approved change came to. `ratings`: a result moved, so the ratings must be recomputed (once, by the caller, after a batch). */
export type ApplyOutcome = { ok: true; changed: boolean; ratings?: boolean } | { ok: false; error: "stale" | "gone" | "bad_proposal" };

/** A source the watcher can look at. Every source declares what it is for and the terms it is read under; a new one starts disabled until those are recorded. */
export interface WatchSource {
  id: string;
  label: string;
  kind: "titles" | "results" | "news" | "details";
  /** the licence or terms it is read under, and the link; shown on the approval screen */
  terms: string;
  enabled: boolean;
  /** looks at the source; absent for a source that is not watched but whose changes can be applied (the vendor's daily update produces its own) */
  run?(ctx: WatchContext): Promise<WatchResult>;
  /** writes one approved change to the live data; only an admin's approval ever calls it. Safe to run twice; refuses a change that no longer fits what is held. */
  apply(main: DatabaseSync, p: { kind: string; targetKey: string; /** the proposal's words (round 346: an older one names its fight only there) */ label?: string; old: unknown; new: unknown; evidence: unknown }): ApplyOutcome;
  /**
   * Round 241 (the owner, 2026-12-22: "use scraped images for fighters we do not have an image for"): the pending changes this says yes to are applied
   * by the run itself, with no one's approval, and marked approved with a note saying so. The rest wait for an admin as before.
   */
  autoApply?: { when(p: { kind: string; targetKey: string; evidence: unknown }): boolean; note: string };
}
