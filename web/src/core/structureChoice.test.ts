import { describe, expect, test } from "vitest";
import { applyVisible, choiceFromOverrides, reconcile, seedChoice, toOverrides, visibleStructures, withChoice, withoutStructures } from "./structureChoice";

const ids = ["a", "b", "c", "d", "e"];

describe("structureChoice", () => {
  test("parte dall'ordine completo e dalle esclusioni del profilo", () => {
    const c = seedChoice(ids, ["c"]);
    expect(visibleStructures(c, ["a", "b", "c"])).toEqual([
      { id: "a", checked: true },
      { id: "b", checked: true },
      { id: "c", checked: false },
    ]);
  });

  test("riordinare le visibili permuta solo i loro posti: le nascoste non si spostano", () => {
    const c = seedChoice(ids, []);
    // visibili b, d, e (a e c nascoste dai filtri): d sale in cima alle visibili
    const next = applyVisible(c, [{ id: "d", checked: true }, { id: "b", checked: true }, { id: "e", checked: true }]);
    expect(next.order).toEqual(["a", "d", "c", "b", "e"]);
  });

  test("le spunte delle visibili si aggiornano, quelle delle nascoste restano", () => {
    const c = seedChoice(ids, ["a", "d"]);
    const next = applyVisible(c, [{ id: "b", checked: false }, { id: "d", checked: true }]);
    expect([...next.excluded].sort()).toEqual(["a", "b"]);
  });

  test("cambiando formato (altre visibili) le scelte restano", () => {
    let c = seedChoice(ids, []);
    c = applyVisible(c, [{ id: "c", checked: true }, { id: "a", checked: false }]); // formato 1: visibili a, c
    const other = visibleStructures(c, ["a", "b", "c", "e"]); // formato 2: più strutture
    expect(other).toEqual([
      { id: "c", checked: true },
      { id: "b", checked: true },
      { id: "a", checked: false },
      { id: "e", checked: true },
    ]);
    expect(toOverrides(c)).toEqual({ orderedStructureIds: ["c", "b", "a", "d", "e"], excludedStructureIds: ["a"] });
  });

  test("reconcile toglie gli id spariti e accoda i nuovi", () => {
    const c = reconcile({ order: ["x", "b", "a"], excluded: new Set(["x", "a"]) }, ["a", "b", "z"]);
    expect(c.order).toEqual(["b", "a", "z"]);
    expect([...c.excluded]).toEqual(["a"]);
  });

  test("la richiesta porta la scelta, l'anteprima solo la modalità", () => {
    const req = { startAt: "2030-01-01T10:00:00.000Z", overrides: { mode: "auto" as const } };
    const c = seedChoice(["a", "b"], ["b"]);
    const full = withChoice(req, c);
    expect(full.overrides).toEqual({ mode: "auto", orderedStructureIds: ["a", "b"], excludedStructureIds: ["b"] });
    expect(withoutStructures(full)).toEqual(req);
    expect(withChoice(req, null)).toEqual(req);
    expect(withoutStructures({ startAt: req.startAt, overrides: { orderedStructureIds: ["a"] } })).toEqual({ startAt: req.startAt });
    expect(choiceFromOverrides(full.overrides)).toEqual(c);
    expect(choiceFromOverrides({ mode: "auto" })).toBeNull();
  });

  test("withoutStructures e withChoice tengono il profilo (sta nella chiave dell'anteprima)", () => {
    const profileId = "00000000-0000-4000-8000-000000000001";
    const req = { startAt: "2030-01-01T10:00:00.000Z", overrides: { profileId } };
    expect(withoutStructures(withChoice(req, seedChoice(["a"], [])))).toEqual(req);
    expect(withChoice(req, seedChoice(["a"], [])).overrides).toEqual({ profileId, orderedStructureIds: ["a"], excludedStructureIds: [] });
    expect(withoutStructures({ ...req, overrides: { ...req.overrides, mode: "auto" as const, orderedStructureIds: ["a"] } }).overrides).toEqual({ profileId, mode: "auto" });
  });
});
