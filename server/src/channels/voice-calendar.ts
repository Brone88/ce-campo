/**
 * Calendar read for the voice `get-calendar` tool (Trello #96): only the STATE of each field by time range.
 * Never player names, phones, booking codes or notes: the string goes to Telnyx, which retains data.
 */
import { brand } from "../config/env";
import type { CalendarState } from "../domain/calendar";

/** Same cap as the other voice strings (`recent_actions`). */
export const VOICE_CALENDAR_MAX_CHARS = 600;
/** The message is one sentence per field: a narrower time range alone would never reach the fields left out. */
export const VOICE_CALENDAR_TRUNCATED = "Per il resto chiedimi un campo solo o un orario più preciso.";
export const VOICE_CALENDAR_NO_SLOTS = "fuori dall'orario di apertura";

/** Spoken word of each state: the only place to change the copy. «disponibile» = an available slot (one «Disponibile» state, Trello #103; DELEGATED_FREE is a legacy row read as available). */
export const VOICE_STATE_WORD: Record<string, string> = {
  VERIFIED_FREE: "disponibile",
  DELEGATED_FREE: "disponibile",
  // the label the gestore reads in the app and in chat: neither free nor busy, never a word with «libero» in it
  UNKNOWN: "da verificare",
  BOOKED: `prenotato con ${brand.serviceName}`,
  EXTERNAL_BUSY: "occupato",
  CLOSED: "chiuso",
  CONFLICT_REPORTED: "prenotato ma con un problema",
};
const wordOf = (state: CalendarState | string) => VOICE_STATE_WORD[state] ?? VOICE_STATE_WORD.UNKNOWN!;

export interface VoiceSlot {
  startAt: Date;
  endAt: Date;
  state: CalendarState | string;
}
export interface VoiceRange {
  from: string;
  to: string;
  /** The spoken word (e.g. «disponibile»): states that sound the same are merged. */
  state: string;
}
export interface VoiceFieldInput {
  name: string;
  timezone: string;
  slots: VoiceSlot[];
}

const hmParts = (d: Date, tz: string) => {
  const p = new Intl.DateTimeFormat("it-IT", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return { h: Number(p.find((x) => x.type === "hour")!.value), m: Number(p.find((x) => x.type === "minute")!.value) };
};
/** «14:30» for the structured output. */
export const clock = (d: Date, tz: string) => {
  const { h, m } = hmParts(d, tz);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};
/** «14» on the hour, «14:30» otherwise (spoken); a range ending at midnight ends «alle 24». */
export const spoken = (d: Date, tz: string, end = false) => {
  const { h, m } = hmParts(d, tz);
  if (end && h === 0 && m === 0) return "24";
  return m === 0 ? String(h) : `${h}:${String(m).padStart(2, "0")}`;
};

/** Contiguous slots with the same spoken word become one range. */
export function mergeRanges(slots: VoiceSlot[]): Array<{ start: Date; end: Date; word: string }> {
  const out: Array<{ start: Date; end: Date; word: string }> = [];
  for (const s of [...slots].sort((a, b) => a.startAt.getTime() - b.startAt.getTime())) {
    const word = wordOf(s.state);
    const last = out[out.length - 1];
    if (last && last.word === word && last.end.getTime() === s.startAt.getTime()) last.end = s.endAt;
    else out.push({ start: s.startAt, end: s.endAt, word });
  }
  return out;
}

function fieldSentence(label: string, tz: string, ranges: ReturnType<typeof mergeRanges>, maxRanges = ranges.length): string {
  if (ranges.length === 0) return `${label}: ${VOICE_CALENDAR_NO_SLOTS}.`;
  const shown = ranges.slice(0, maxRanges);
  const parts = shown.map((r, i) => {
    // «poi … fino alle» leaves the start unsaid: only when the range starts where the one before ends
    const last = i === shown.length - 1 && shown.length > 1 && maxRanges === ranges.length && shown[i - 1]!.end.getTime() === r.start.getTime();
    return last ? `poi ${r.word} fino alle ${spoken(r.end, tz, true)}` : `${r.word} dalle ${spoken(r.start, tz)} alle ${spoken(r.end, tz, true)}`;
  });
  return `${label}: ${parts.join(", ")}.`;
}

/** The sentence for the assistant to read (≤ VOICE_CALENDAR_MAX_CHARS) and the structured ranges. */
export function voiceCalendar(dayLabel: string, fs: VoiceFieldInput[]): { message: string; fields: Array<{ field: string; ranges: VoiceRange[] }> } {
  const merged = fs.map((f) => ({ f, ranges: mergeRanges(f.slots) }));
  const fields = merged.map(({ f, ranges }) => ({ field: f.name, ranges: ranges.map((r) => ({ from: clock(r.start, f.timezone), to: clock(r.end, f.timezone), state: r.word })) }));
  // the day is said once, in front of the first field: «Mercoledì 15 luglio, Campo A: … Campo B: …»
  const day = dayLabel.charAt(0).toUpperCase() + dayLabel.slice(1);
  const labelOf = (i: number, name: string) => (i === 0 ? `${day}, ${name}` : name);
  if (merged.length > 1 && merged.every((m) => m.ranges.length === 0)) return { message: `${day}: ${VOICE_CALENDAR_NO_SLOTS}.`, fields };
  const sentences = merged.map(({ f, ranges }, i) => fieldSentence(labelOf(i, f.name), f.timezone, ranges));
  const all = sentences.join(" ");
  if (all.length <= VOICE_CALENDAR_MAX_CHARS) return { message: all, fields };

  const budget = VOICE_CALENDAR_MAX_CHARS - VOICE_CALENDAR_TRUNCATED.length - 1;
  const kept: string[] = [];
  for (const s of sentences) {
    if ([...kept, s].join(" ").length > budget) break;
    kept.push(s);
  }
  if (kept.length === 0) {
    // not even the first field fits: drop its trailing ranges until it does
    const { f, ranges } = merged[0]!;
    for (let n = ranges.length - 1; n >= 1; n--) {
      const s = fieldSentence(labelOf(0, f.name), f.timezone, ranges, n);
      if (s.length <= budget) {
        kept.push(s);
        break;
      }
    }
    if (kept.length === 0) kept.push(sentences[0]!.slice(0, budget).trimEnd());
  }
  return { message: `${kept.join(" ")} ${VOICE_CALENDAR_TRUNCATED}`, fields };
}
