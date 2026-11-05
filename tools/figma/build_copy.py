"""Build docs/figma/copy.json from the Figma metadata dump + the HTML mockup.

Figma's get_metadata truncates text-layer names at ~56 chars. For each TEXT
node we keep the name when it looks complete; otherwise we look for a string
in the mockup sources that starts with the same prefix and take it up to the
next markup/string delimiter. Unresolved texts are flagged, never invented.

Usage: python -I tools/figma/build_copy.py
"""
import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
META = ROOT / "docs/figma/metadata-29-223.xml"
MOCK = ROOT / "docs/riferimenti/mockup-site"
OUT = ROOT / "docs/figma/copy.json"
TRUNC_LEN = 55

node_re = re.compile(r'<text id="([^"]+)" name="([^"]*)"')
corpus = []
for f in sorted(MOCK.iterdir()):
    if f.suffix in (".js", ".html"):
        t = f.read_text(encoding="utf-8")
        t = re.sub(r"<[^>]+>", "\u0000", t)  # tags become hard delimiters
        t = html.unescape(t)
        corpus.append((f.name, t))

DELIMS = "\u0000'\"`\n"


def complete(prefix: str):
    best = None
    for name, text in corpus:
        start = text.find(prefix)
        while start != -1:
            end = start + len(prefix)
            while end < len(text) and text[end] not in DELIMS and text[end:end + 2] != "${":
                end += 1
            cand = text[start:end].strip()
            if best is None or len(cand) > len(best[0]):
                best = (cand, name)
            start = text.find(prefix, start + 1)
    return best


import xml.etree.ElementTree as ET

tree = ET.fromstring(META.read_text(encoding="utf-8"))
parent_of = {c: p for p in tree.iter() for c in p}


def is_annotation(el):
    # Board descriptions sit directly under the "UC xx / Tavole" frame: notes, not app copy.
    par = parent_of.get(el)
    return par is not None and "/ Tavole" in par.get("name", "")


out = {}
stats = {"complete": 0, "resolved": 0, "unresolved": 0, "annotation": 0}
for el in tree.iter("text"):
    nid, name = el.get("id"), el.get("name")
    if is_annotation(el):
        out[nid] = {"text": name, "source": "figma-annotation"}
        stats["annotation"] += 1
        continue
    if len(name) < TRUNC_LEN:
        out[nid] = {"text": name, "source": "figma"}
        stats["complete"] += 1
        continue
    hit = complete(name)
    if hit and len(hit[0]) > len(name):
        out[nid] = {"text": hit[0], "source": f"mockup:{hit[1]}", "figmaPrefix": name}
        stats["resolved"] += 1
    else:
        out[nid] = {"text": name, "source": "figma-truncated", "todo": f"TODO(copy:{nid})"}
        stats["unresolved"] += 1

OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print(stats)
