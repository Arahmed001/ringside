"use client";

import type { useT } from "@/components/i18n";

type T = ReturnType<typeof useT>;
/** The heading of a kind of change in the approval queue, in the reader's language; a kind with no words of its own is shown as the data calls it. Round 272: shared by the queue and its summary. */
export const kindTitle = (t: T, kind: string): string => kind === "fight_added" ? t("Main events the vendor does not have, from Wikipedia records") : kind === "field_change" ? t("Changes to details we hold") : kind === "result_change" ? t("Results") : kind === "result_set" ? t("Wikipedia results the vendor's outcome agrees with") : kind === "result_set_alone" ? t("Wikipedia results with no vendor outcome to compare") : kind === "result_set_conflict" ? t("Wikipedia results the vendor's outcome contradicts") : kind === "team_added" ? t("Trainers, managers, gyms and promoters named in Wikipedia articles") : kind === "team_dated" ? t("Trainers a news story says a fighter started with") : kind === "team_ended" ? t("Trainers a news story says a fighter split with") : kind === "list_change" ? t("Official ranking lists") : kind === "reign_added" ? t("New title reigns") : kind === "reign_removed" ? t("Title reigns no longer on the page") : kind === "reign_changed" ? t("Changed title reigns") : kind;
