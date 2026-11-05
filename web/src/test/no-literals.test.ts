import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const root = join(__dirname, "..");

function walk(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, ext) : ext.test(p) ? [p] : [];
  });
}

function visibleLiterals(file: string): string[] {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n) && n.text.trim() !== "") out.push(n.text.trim());
    if (ts.isJsxExpression(n) && n.expression && ts.isStringLiteral(n.expression) && n.expression.text.trim() !== "") {
      out.push(n.expression.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("nessuna stringa visibile nei componenti e nelle pagine", () => {
  const files = ["components", "pages", "config", "core"]
    .flatMap((d) => walk(join(root, d), /\.tsx$/))
    .filter((f) => !f.endsWith(".test.tsx"));

  test.each(files.map((f) => [f.slice(root.length + 1), f]))("%s", (_name, f) => {
    expect(visibleLiterals(f as string)).toEqual([]);
  });

  test("nessun nome di brand nei sorgenti", () => {
    const all = walk(root, /\.(ts|tsx|css)$/).filter((f) => !f.includes("generated") && !f.includes(".test."));
    for (const f of all) expect(readFileSync(f, "utf8")).not.toMatch(/ori(?:etta)|c.è camp|digital mo/i);
  });
});
