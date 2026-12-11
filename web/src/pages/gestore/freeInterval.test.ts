import { describe, expect, test } from "vitest";
import { isHalfHourText, localInstant, resolveFreeInterval } from "./freeInterval";

const TZ = "Europe/Rome";
const at = (local: string) => localInstant(local.slice(0, 10), Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16)), TZ);
const iso = (local: string) => new Date(at(local)).toISOString();
const NOW = new Date("2026-11-01T00:00:00.000Z");
const check = { checkStartAt: iso("2026-11-12T20:00"), checkEndAt: iso("2026-11-12T21:30"), tz: TZ, now: NOW };

describe("localInstant", () => {
  test("ora solare e ora legale di Roma", () => {
    expect(new Date(at("2026-11-12T20:00")).toISOString()).toBe("2026-11-12T19:00:00.000Z");
    expect(new Date(at("2026-07-12T20:00")).toISOString()).toBe("2026-07-12T18:00:00.000Z");
  });
  test("oltre le 24 passa al giorno dopo", () => {
    expect(at("2026-11-12T00:00") + 25 * 3600_000).toBe(localInstant("2026-11-12", 25 * 60, TZ));
  });
});

describe("resolveFreeInterval", () => {
  const r = (from: string, to: string, extra: Partial<Parameters<typeof resolveFreeInterval>[0]> = {}) => resolveFreeInterval({ ...check, from, to, ...extra });
  test("ok prima della verifica", () => {
    expect(r("18:00", "19:30")).toEqual({ ok: true, start: at("2026-11-12T18:00"), end: at("2026-11-12T19:30") });
  });
  test("uguali: same; orari mancanti: unclear", () => {
    expect(r("18:00", "18:00")).toEqual({ ok: false, code: "same" });
    expect(r("", "18:00")).toEqual({ ok: false, code: "unclear" });
  });
  test("non su :00/:30: half_hour", () => {
    expect(r("18:10", "19:30")).toEqual({ ok: false, code: "half_hour" });
    expect(isHalfHourText("18:30")).toBe(true);
    expect(isHalfHourText("18:15")).toBe(false);
  });
  test("passato", () => {
    expect(r("18:00", "19:30", { now: new Date(at("2026-11-12T19:00")) })).toEqual({ ok: true, start: at("2026-11-12T18:00"), end: at("2026-11-12T19:30") });
    expect(r("18:00", "19:30", { now: new Date(at("2026-11-12T19:30")) })).toEqual({ ok: false, code: "past" });
  });
  test("sovrapposizione con l'occupato e copertura", () => {
    const busy = { from: check.checkStartAt, to: check.checkEndAt };
    expect(r("20:30", "22:00", { busy })).toEqual({ ok: false, code: "overlaps_busy" });
    expect(r("21:30", "22:30", { busy })).toMatchObject({ ok: true });
    expect(r("19:30", "22:00", { busy: { from: iso("2026-11-13T05:00"), to: iso("2026-11-13T05:30") } })).toEqual({ ok: false, code: "covers_slot" });
  });
  test("senza intervallo occupato: la sovrapposizione con lo slot richiesto è ammessa, comprenderlo no", () => {
    expect(r("20:30", "22:00")).toMatchObject({ ok: true });
    expect(r("19:30", "22:00")).toEqual({ ok: false, code: "covers_slot" });
  });
  test("una verifica a cavallo di mezzanotte: «00:30 – 02:00» è il giorno dopo; «22:00 – 23:00» è prima", () => {
    const mid = { checkStartAt: iso("2026-11-12T23:00"), checkEndAt: iso("2026-11-13T00:30") };
    expect(r("00:30", "02:00", mid)).toEqual({ ok: true, start: at("2026-11-13T00:30"), end: at("2026-11-13T02:00") });
    expect(r("21:00", "22:30", mid)).toEqual({ ok: true, start: at("2026-11-12T21:00"), end: at("2026-11-12T22:30") });
  });
  test("un orario libero che attraversa mezzanotte (23:00 – 01:00)", () => {
    expect(r("23:00", "01:00")).toEqual({ ok: true, start: at("2026-11-12T23:00"), end: at("2026-11-13T01:00") });
  });
  test("la sera prima già passata: past", () => {
    const after = { checkStartAt: iso("2026-11-13T00:30"), checkEndAt: iso("2026-11-13T02:00") };
    expect(r("22:00", "23:30", { ...after, now: new Date(at("2026-11-12T23:30")) })).toEqual({ ok: false, code: "past" });
  });
  test("nessuno spostamento oltre 6 ore: resta sul giorno della verifica", () => {
    const early = { checkStartAt: iso("2026-11-13T00:30"), checkEndAt: iso("2026-11-13T02:00") };
    // 07:00–08:00 dista più di 6 ore dalla fine: niente sera prima, resta il 13
    expect(r("07:00", "08:00", early)).toEqual({ ok: true, start: at("2026-11-13T07:00"), end: at("2026-11-13T08:00") });
    const mid = { checkStartAt: iso("2026-11-12T23:00"), checkEndAt: iso("2026-11-13T00:30") };
    // 07:00–08:00 del 13 starebbe a più di 6 ore dalla fine: non si sposta al giorno dopo, resta il 12
    expect(r("07:00", "08:00", mid)).toEqual({ ok: true, start: at("2026-11-12T07:00"), end: at("2026-11-12T08:00") });
  });
  test("giorno del cambio d'ora (ultima domenica di marzo e di ottobre, Roma)", () => {
    const spring = { checkStartAt: iso("2027-03-28T20:00"), checkEndAt: iso("2027-03-28T21:30"), now: new Date("2027-03-01T00:00:00Z") };
    // 28 marzo 2027: alle 02:00 si passa alle 03:00, la giornata dura 23 ore; la sera è già ora legale (UTC+2)
    expect(r("18:00", "19:30", spring)).toEqual({ ok: true, start: Date.UTC(2027, 2, 28, 16, 0), end: Date.UTC(2027, 2, 28, 17, 30) });
    expect(r("23:00", "01:00", spring)).toEqual({ ok: true, start: Date.UTC(2027, 2, 28, 21, 0), end: Date.UTC(2027, 2, 28, 23, 0) });
    const autumn = { checkStartAt: iso("2026-10-25T20:00"), checkEndAt: iso("2026-10-25T21:30"), now: new Date("2026-10-01T00:00:00Z") };
    // 25 ottobre 2026: alle 03:00 si torna alle 02:00, la giornata dura 25 ore; la sera è ora solare (UTC+1)
    expect(r("18:00", "19:30", autumn)).toEqual({ ok: true, start: Date.UTC(2026, 9, 25, 17, 0), end: Date.UTC(2026, 9, 25, 18, 30) });
    expect(r("23:00", "01:00", autumn)).toEqual({ ok: true, start: Date.UTC(2026, 9, 25, 22, 0), end: Date.UTC(2026, 9, 26, 0, 0) });
    expect(r("20:30", "22:00", { ...autumn, busy: { from: autumn.checkStartAt, to: autumn.checkEndAt } })).toEqual({ ok: false, code: "overlaps_busy" });
  });
  test("una verifica appena dopo mezzanotte: «22:00 – 23:30» è la sera prima", () => {
    const after = { checkStartAt: iso("2026-11-13T00:30"), checkEndAt: iso("2026-11-13T02:00") };
    expect(r("22:00", "23:30", after)).toEqual({ ok: true, start: at("2026-11-12T22:00"), end: at("2026-11-12T23:30") });
  });
});
