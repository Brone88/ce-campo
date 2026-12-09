import { describe, expect, test } from "vitest";
import { applyDrag, edgeSpeed, hitTest, keysInRect, rectOf, type DragGeometry } from "./dragSelect";

// due colonne da 100px, 4 righe da 30px con vuoto di 10px: altezza 4*30 + 3*10 = 150
const geo: DragGeometry = { cols: [{ left: 0, right: 100 }, { left: 110, right: 210 }], top: 200, height: 150, rows: 4, rowGap: 10 };

describe("hitTest", () => {
  test("il centro di una cella", () => {
    expect(hitTest({ x: 50, y: 215 }, geo)).toEqual({ col: 0, row: 1 });
    expect(hitTest({ x: 160, y: 200 + 2 * 40 + 15 }, geo)).toEqual({ col: 1, row: 3 });
  });
  test("lo spazio tra le righe va alla più vicina", () => {
    expect(hitTest({ x: 50, y: 200 + 30 + 4 }, geo).row).toBe(1);
    expect(hitTest({ x: 50, y: 200 + 30 + 6 }, geo).row).toBe(2);
  });
  test("fuori dai bordi si ferma al più vicino", () => {
    expect(hitTest({ x: -50, y: 0 }, geo)).toEqual({ col: 0, row: 1 });
    expect(hitTest({ x: 999, y: 9999 }, geo)).toEqual({ col: 1, row: 4 });
    // nel vuoto tra le colonne
    expect(hitTest({ x: 108, y: 215 }, geo).col).toBe(1);
    expect(hitTest({ x: 102, y: 215 }, geo).col).toBe(0);
  });
});

describe("rectOf", () => {
  const event = { col: 1, rowStart: 4, rowEnd: 6 };
  test("la partenza da un evento copre tutte le sue righe", () => {
    expect(rectOf(event, { col: 1, row: 5 })).toEqual({ colFrom: 1, colTo: 1, rowFrom: 4, rowTo: 6 });
  });
  test("verso l'alto e verso sinistra", () => {
    expect(rectOf(event, { col: 0, row: 2 })).toEqual({ colFrom: 0, colTo: 1, rowFrom: 2, rowTo: 6 });
  });
  test("verso il basso e a destra", () => {
    expect(rectOf({ col: 0, rowStart: 2, rowEnd: 2 }, { col: 3, row: 8 })).toEqual({ colFrom: 0, colTo: 3, rowFrom: 2, rowTo: 8 });
  });
});

describe("keysInRect", () => {
  const columns = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const byDay = new Map([
    ["a", [{ key: "a1", row: 1, rows: 1 }, { key: "a2", row: 2, rows: 3 }, { key: "a3", row: 6, rows: 1 }]],
    ["b", [{ key: "b1", row: 1, rows: 1 }, { key: "b2", row: 2, rows: 1 }]],
    ["c", [{ key: "c1", row: 1, rows: 2 }]],
  ]);
  const none = { endedKeys: new Set<string>(), selectedColumns: new Set<string>() };
  test("un evento toccato solo in parte entra", () => {
    expect(keysInRect({ colFrom: 0, colTo: 0, rowFrom: 4, rowTo: 4 }, columns, byDay, none)).toEqual(["a2"]);
  });
  test("più colonne", () => {
    expect(keysInRect({ colFrom: 0, colTo: 1, rowFrom: 1, rowTo: 2 }, columns, byDay, none)).toEqual(["a1", "a2", "b1", "b2"]);
  });
  test("salta i blocchi finiti e i giorni interi", () => {
    const skip = { endedKeys: new Set(["a1"]), selectedColumns: new Set(["b"]) };
    expect(keysInRect({ colFrom: 0, colTo: 2, rowFrom: 1, rowTo: 2 }, columns, byDay, skip)).toEqual(["a2", "c1"]);
  });
});

describe("applyDrag", () => {
  test("aggiunge senza toccare l'originale", () => {
    const sel = new Set(["x"]);
    const out = applyDrag(sel, ["y", "z"], "add");
    expect([...out].sort()).toEqual(["x", "y", "z"]);
    expect([...sel]).toEqual(["x"]);
  });
  test("toglie", () => {
    expect([...applyDrag(new Set(["x", "y"]), ["y", "q"], "remove")]).toEqual(["x"]);
  });
});

describe("edgeSpeed", () => {
  test("zero lontano dai bordi", () => expect(edgeSpeed(300, 100, 700)).toBe(0));
  test("sale vicino al bordo alto, fino al massimo", () => {
    expect(edgeSpeed(124, 100, 700)).toBe(-6);
    expect(edgeSpeed(50, 100, 700)).toBe(-12);
  });
  test("scende vicino al bordo basso, proporzionale", () => {
    expect(edgeSpeed(676, 100, 700)).toBe(6);
    expect(edgeSpeed(900, 100, 700)).toBe(12);
  });
  test("bordi degeneri: nessuno scorrimento", () => expect(edgeSpeed(5, 0, 0)).toBe(0));
});
