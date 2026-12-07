import { useCopy } from "../../lib/useCopy";

/** Durata a parole: «30 min», «1 h», «4 h 30 min». */
export function useFormatDuration() {
  const t = useCopy();
  return (minutes: number) => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h > 0 && m > 0) return t("calendar.duration.hMin", { h, m });
    if (h > 0) return t("calendar.duration.h", { h });
    return t("calendar.duration.min", { m });
  };
}
