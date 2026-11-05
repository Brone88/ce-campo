"""Generate docs/05-figma-map.md: every Figma UC/screen node -> PWA route -> rule -> API.

Usage: python -I tools/figma/build_map.py
"""
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
tree = ET.fromstring((ROOT / "docs/figma/metadata-29-223.xml").read_text(encoding="utf-8"))

# uc -> (route, rule doc §, backend contract)
M = {
 "01": ("/prenota (chat home); gate «Completa il tuo accesso»", "02 §3 gate; 01 §1", "GET /api/me, GET /api/config"),
 "02": ("/prenota chat + dettatura", "01 §2.2", "POST /api/chat, POST /api/chat/transcribe"),
 "03": ("/prenota/riepilogo (FEATURE_SEARCH_RECAP)", "01 §2.2; D3", "POST /api/searches/preview, POST /api/searches, PUT /api/me/prefs"),
 "04": ("/prenota/modulo", "01 §2", "GET /api/catalog, POST /api/searches/preview"),
 "05": ("/prenota/ricerca/:id", "01 §4–5", "GET /api/searches/:id, SSE /api/events"),
 "06": ("/prenota/ricerca/:id · /gestore (notifica)", "01 §5.1 punto 1, §6", "arbitraggio dominio"),
 "07": ("/prenota/ricerca/:id", "01 §5.1 FIFO", "arbitraggio dominio"),
 "08": ("/prenota/ricerca/:id", "01 §5.1 punto 3, §5.3", "POST /api/searches/:id/options/:optionId/accept|decline"),
 "09": ("/prenota/ricerca/:id", "01 §5.2", "commit atomico (EXCLUDE gist)"),
 "10": ("/prenota/ricerca/:id", "01 §4.6", "—"),
 "11": ("/prenota (chat)", "01 §2.2; D6", "POST /api/searches/:id/cancel"),
 "12": ("/storico, /storico/:bookingId", "01 §5.3", "GET /api/bookings, GET /api/bookings/:id"),
 "13": ("/gestore (chat)", "03 §2", "GET /api/gestore/checks"),
 "14": ("/gestore (chat)", "03 §2", "POST /api/gestore/checks/:id/answer"),
 "15": ("/gestore (chat)", "03 §2", "POST /api/gestore/checks/:id/answer {no, busyFrom, busyTo, reason}"),
 "16": ("/gestore (chat) + giocatore", "03 §3; 01 §4.7", "POST /api/gestore/external-events"),
 "17": ("/gestore/prenotazioni/:id/variazione · /storico/:id", "03 §7; 01 §8", "POST /api/bookings/:id/conflict, POST /api/bookings/:id/alternatives/:optionId/accept"),
 "18": ("/gestore, /gestore/calendario, /gestore/account", "03 §6, §9", "GET /api/gestore/calendar"),
 "19": ("/gestore (chat)", "03 §3", "DELETE /api/gestore/external-events/:id"),
 "20": ("/gestore/prenotazioni/:id, /gestore/eventi/:id", "03 §3–4", "GET /api/gestore/bookings/:id"),
 "21": ("template WhatsApp/Telegram", "03 §4", "outbox notifiche"),
 "22": ("/gestore/account/abbonamento", "03 §8; D1, D19", "GET/PUT /api/gestore/service-state (contatore consumi rimosso: D19)"),
 "23": ("—", "01 §4.4, §5.2", "single-flight + EXCLUDE gist"),
 "24": ("/account, /account/canali", "02 §4–6", "/api/me/channels/*"),
 "25": ("/accedi, /recupera", "02 §1", "/api/auth/login, /api/auth/password/*, /api/auth/passkey/*, /api/auth/google/*"),
 "26": ("/registrati, /verifiche", "02 §2", "/api/auth/register, /api/auth/email/otp/*, /api/auth/phone/otp/*, /identity/spid/*"),
 "27": ("/gestore/registrazione, /gestore/account/struttura, /gestore/account/campi", "03 §1", "/api/gestore/register, /api/gestore/structure, /api/gestore/fields"),
 "28": ("/gestore (chat), /gestore/calendario", "03 §6", "POST /api/gestore/delegations/:id/revoke"),
 "29": ("/account/preferenze", "01 §2.1", "GET/PUT /api/me/prefs"),
 "30": ("/prenota/ricerca/:id", "01 §0.6, §0.14", "arbitraggio dominio"),
 "31": ("/gestore/calendario", "03 §6", "POST /api/gestore/delegations {single}"),
 "32": ("/gestore/calendario", "03 §6", "POST /api/gestore/delegations/preview|{multi}"),
 "33": ("/gestore/calendario/ricorrenza", "03 §6", "POST /api/gestore/delegations/preview|{recurring}"),
 "34": ("/gestore/account/canali", "03 §5; D2, D2 bis", "GET/PUT /api/gestore/channels, PUT /api/gestore/call-windows"),
 "35": ("— (telefonata)", "03 §4–5", "job retry chiamata Telnyx"),
 "36": ("/gestore/calendario?vista=settimana", "03 §6", "GET /api/gestore/calendar"),
}

lines = ["# 05 · Mappa Figma ↔ regole ↔ implementazione", "",
 "Generato da `tools/figma/build_map.py` sul metadata `docs/figma/metadata-29-223.xml` (file `7K9SRPcHIBd1wB2kBSV2gw`, canvas `29:223`).",
 "Testi completi: `docs/figma/copy.json`. Regole: `01`–`03`, `00-decisioni.md`.",
 "Le schermate «Sites mobile» vanno rese in stile Tavole (D7). L'admin è su un'altra pagina Figma più `riferimenti/mockup-site` (vedi `06-admin.md`).", ""]
for sec in tree.findall("section"):
    name = sec.get("name")
    uc = name.split("·")[0].replace("UC", "").strip()
    route, rule, api = M.get(uc, ("?", "?", "?"))
    lines += [f"## {name} · `{sec.get('id')}`", "",
              f"- **Route PWA:** {route}", f"- **Regola:** {rule}", f"- **Backend:** {api}", "",
              "| Nodo | Schermata | Tipo |", "|---|---|---|"]
    for board in sec.findall("frame"):
        kind = "Sites → stile Tavole" if board.get("name", "").startswith("Sites") else "Tavola"
        states = [f for f in board.iter("frame") if f.get("name", "").startswith("Stato ")]
        if states:
            for st in states:
                title = next((t.get("name") for t in st.findall("text")), st.get("name"))
                lines.append(f"| `{st.get('id')}` | {title} | {kind} |")
        else:
            lines.append(f"| `{board.get('id')}` | {board.get('name')} | {kind} |")
    lines.append("")
syms = [s for s in tree.findall("symbol")]
lines += ["## Componenti (symbol)", "", "| Nodo | Componente |", "|---|---|"] + [f"| `{s.get('id')}` | {s.get('name')} |" for s in syms]
(ROOT / "docs/05-figma-map.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
print(len(lines))
