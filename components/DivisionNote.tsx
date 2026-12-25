"use client";
import Link from "@/components/L";
import { useT } from "@/components/i18n";
import { useAccount } from "@/components/hooks/useAccount";
import { divisionLabel } from "@/lib/divisions";

/**
 * Round 270 (the owner's option 5): on a fight's page, for administrators only, a note when the fight is held in a division far from both fighters' own
 * (the same test as Retirement rounds, Division): the likely division, and where to correct it from a source.
 */
export function DivisionNote({ held, likely, usual, sex }: { held: string; likely: string; usual: [string, string]; sex: "male" | "female" }) {
  const t = useT();
  const me = useAccount();
  if (me?.role !== "admin") return null;
  const d = (x: string) => divisionLabel(x, sex, t);
  return (
    <p role="note" className="mt-3 rounded-xl border border-gold/40 p-3 text-start text-xs">
      <span className="font-semibold text-gold">{t("Division likely wrong")}</span>{" · "}
      {t("Held at {held}; both fighters' own divisions around then are {a} and {b}, so likely {likely}. Correct it from a source in the form below.", { held: d(held), a: d(usual[0]), b: d(usual[1]), likely: d(likely) })}{" "}
      <Link href="/review/retirements#sec-divisions" className="underline decoration-dotted">{t("All such fights")}</Link>
    </p>
  );
}
