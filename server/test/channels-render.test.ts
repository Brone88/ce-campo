import { describe, expect, it } from "vitest";
import { agentForms } from "@cecampo/shared";
import { pickChannel, type ResolveInput } from "../src/domain/channels";
import { MOVE_PLAYER_NO_CANCEL_LABEL, baseVoiceVariables, checkFieldChoice, checkFieldChoiceRows, emailTextOf, openingLine, renderNotification, spellCode, todayForVoice } from "../src/channels/templates";
import { renderForText } from "../src/agent/widgets";
import { pushBodyOf } from "../src/channels/dispatcher";
import { generateWhatsAppCode, normalizeWhatsAppCode } from "../src/channels/linking/whatsapp-link";

const brand = { ...agentForms("Gaia"), agentGender: "f" as const, serviceName: "Campo Test", companyName: "X", tagline: "t", poweredBy: "" };
const CHECK = "11111111-1111-4111-8111-111111111111";

describe("templates", () => {
  it("renders the check request with yes/no buttons carrying the id", () => {
    const r = renderNotification("check.request", { checkId: CHECK, structureName: "S", fieldName: "Campo 1", startAt: "2026-11-06T19:30:00Z" }, brand);
    expect(r.text).toContain("Nuova richiesta di prenotazione per S.");
    expect(r.buttons.map((b) => b.title)).toEqual(["Sì, libero", "No, occupato"]);
    expect(r.buttons[0]!.id).toBe(`chk:${CHECK}:y`);
    expect(Buffer.byteLength(r.buttons[0]!.id)).toBeLessThanOrEqual(64);
    expect(r.text).not.toMatch(/Orietta|Joker/);
  });
  it("check.request: apre come il template «richiesta_disponibilita» e ne prepara i parametri", () => {
    const r = renderNotification("check.request", { checkId: CHECK, structureName: "Sporting", footballType: 5, startAt: "2026-11-06T19:30:00Z", endAt: "2026-11-06T21:00:00Z" }, brand);
    expect(r.text.split("\n")[0]).toBe("Nuova richiesta di prenotazione per Sporting.");
    expect(r.waTemplate).toEqual({
      key: "check",
      bodyParams: ["Sporting", "calcio a 5", expect.stringContaining("20:30")],
      quickReplies: [`chk:${CHECK}:y`, `chk:${CHECK}:n`],
    });
  });
  it("booking.notice: parametri del template WhatsApp, giocatore vuoto = «—»", () => {
    const base = { bookingId: CHECK, code: "CC-1042", structureName: "Sporting", fieldName: "Campo 2", startAt: "2026-11-06T19:30:00Z", endAt: "2026-11-06T21:00:00Z" };
    const full = renderNotification("booking.notice", { ...base, player: { firstName: "Luca", lastName: "Rossi", phone: "+393331234567" } }, brand).waTemplate!;
    expect(full.key).toBe("notice");
    expect(full.bodyParams[0]).toBe("#CC-1042");
    expect(full.bodyParams[1]).toBe("Sporting · Campo 2");
    expect(full.bodyParams[3]).toBe("Luca Rossi · +393331234567");
    expect(full.bodyParams[4]).toBe("Campo Test");
    expect(full.quickReplies).toEqual([`cfl:${CHECK}`]);
    expect(renderNotification("booking.notice", base, brand).waTemplate!.bodyParams[3]).toBe("—");
  });
  describe("template WhatsApp del giocatore", () => {
    const base = { structureName: "Sporting", fieldName: "Campo 2", startAt: "2026-11-21T17:00:00Z", endAt: "2026-11-21T18:30:00Z" };
    const OPT = "22222222-2222-4222-8222-222222222222";
    it("player.booked: codice e «struttura · campo, quando», nessun bottone", () => {
      const t = renderNotification("player.booked", { ...base, code: "CC-1042" }, brand).waTemplate!;
      expect(t.key).toBe("booked");
      expect(t.bodyParams).toEqual(["#CC-1042", "Sporting · Campo 2, sabato 21 novembre alle 18:00 (fino alle 19:30)"]);
      expect(t.quickReplies).toEqual([]);
      expect(renderNotification("player.booked", {}, brand).waTemplate!.bodyParams).toEqual(["—", "—"]);
    });
    it("player.option_available: campo, quando e payload pop:", () => {
      const t = renderNotification("player.option_available", { ...base, optionId: OPT }, brand).waTemplate!;
      expect(t.key).toBe("option");
      expect(t.bodyParams).toEqual(["Sporting · Campo 2", "sabato 21 novembre alle 18:00 (fino alle 19:30)"]);
      expect(t.quickReplies).toEqual([`pop:${OPT}:y`, `pop:${OPT}:n`]);
    });
    it("player.option_available con alternativeTo (#99): riga e titolo dell'altro orario, template WhatsApp dedicato", () => {
      const alt = renderNotification("player.option_available", { ...base, optionId: OPT, alternativeTo: "2026-11-21T16:00:00Z" }, brand);
      expect(alt.title).toBe("La struttura propone un altro orario");
      expect(alt.text.split("\n")).toEqual([
        "Alle 17:00 non c'è posto, ma la struttura propone un altro orario.",
        "Sporting · Campo 2, sabato 21 novembre alle 18:00 (fino alle 19:30)",
        "Lo prenotiamo? Dimmi sì, oppure no e continuo a cercare.",
      ]);
      expect(alt.waTemplate).toMatchObject({ key: "optionAlternative", bodyParams: ["17:00", "Sporting · Campo 2", "sabato 21 novembre alle 18:00 (fino alle 19:30)"] });
      const plain = renderNotification("player.option_available", { ...base, optionId: OPT }, brand);
      expect(plain.title).toBe("Vuoi prenotare?");
      expect(plain.text.split("\n")[0]).toBe("Ho trovato un campo libero!");
    });
    it("player.conflict: motivo = testo del gestore, altrimenti l'etichetta (mai l'enum), tagliato a 300", () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", reason: "already_busy" };
      const withText = renderNotification("player.conflict", { ...p, details: "  Campo   allagato " }, brand).waTemplate!;
      expect(withText.key).toBe("conflict");
      expect(withText.bodyParams).toEqual(["#CC-7", "Sporting · Campo 2", "sabato 21 novembre alle 18:00 (fino alle 19:30)", "Campo allagato"]);
      expect(withText.quickReplies).toEqual([`pcf:${CHECK}:y`, `pcf:${CHECK}:n`]);
      expect(renderNotification("player.conflict", p, brand).waTemplate!.bodyParams[3]).toBe("Già occupato");
      expect(renderNotification("player.conflict", { ...p, reason: "closure" }, brand).waTemplate!.bodyParams[3]).toBe("Chiusura");
      expect(renderNotification("player.conflict", { ...p, reason: "other", details: null }, brand).waTemplate!.bodyParams[3]).toBe("Altro");
      expect(renderNotification("player.conflict", { ...p, details: "x".repeat(500) }, brand).waTemplate!.bodyParams[3]).toHaveLength(300);
    });
    it("player.conflict: «Altro» con motivo mostra solo il motivo scritto; conflictReportReply chiede il motivo se manca", async () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", reason: "other", details: "Torneo aziendale" };
      expect(renderNotification("player.conflict", p, brand).waTemplate!.bodyParams[3]).toBe("Torneo aziendale");
      const { conflictReportReply, ASK_CANCEL_REASON, otherReasonContext } = await import("../src/channels/templates");
      expect(conflictReportReply({ status: "rejected", reason: "details_required" })).toBe("Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore.");
      expect(ASK_CANCEL_REASON).toBe("Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore.");
      expect(otherReasonContext("CC-7")).toBe('(Il gestore ha scelto "Altro" per la prenotazione #CC-7 e gli è stato chiesto il motivo e se si può giocare lo stesso: il suo prossimo messaggio risponde. Se non si può giocare usa cancel_booking con reason other e il motivo in details; se si può giocare usa add_booking_note con il motivo. Se non è chiaro, chiediglielo.)');
    });
    it("player.conflict annullata dalla struttura (S3b): titolo, motivo e offerta «cerca un altro campo»; con l'offerta il template è conflictCancelledRetry con i bottoni prt:", () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", stage: "cancelled", alternatives: 0, reason: "other", details: "Campo allagato", retryOffer: true };
      const r = renderNotification("player.conflict", p, brand);
      expect(r.title).toBe("Prenotazione annullata");
      expect(r.text).toBe("Mi dispiace, la struttura ha annullato la tua prenotazione #CC-7.\nMotivo: Campo allagato\nVuoi che cerchi un altro campo alla stessa ora? Dimmi sì e parto.");
      expect(r.waTemplate).toMatchObject({ key: "conflictCancelledRetry", quickReplies: [`prt:${CHECK}:y`, `prt:${CHECK}:n`] });
      expect(r.waTemplate!.bodyParams[3]).toBe("Campo allagato");
      // senza altre strutture da provare l'offerta non c'è
      expect(renderNotification("player.conflict", { ...p, retryOffer: false }, brand).text).toBe("Mi dispiace, la struttura ha annullato la tua prenotazione #CC-7.\nMotivo: Campo allagato");
      expect(renderNotification("player.conflict", { ...p, retryOffer: false, details: null, reason: "closure" }, brand).text).toBe("Mi dispiace, la struttura ha annullato la tua prenotazione #CC-7.\nMotivo: Chiusura");
    });
    it("email: l'offerta resta ma senza «Dimmi sì e parto.»", async () => {
      const { emailTextOf } = await import("../src/channels/templates");
      const p = { ...base, bookingId: CHECK, code: "CC-7", stage: "cancelled", alternatives: 0, reason: "closure", retryOffer: true };
      const text = renderNotification("player.conflict", p, brand).text;
      expect(text).toContain("Dimmi sì e parto.");
      expect(emailTextOf(text)).toBe("Mi dispiace, la struttura ha annullato la tua prenotazione #CC-7.\nMotivo: Chiusura\nVuoi che cerchi un altro campo alla stessa ora?");
    });
    it("gestore.conflict_ack: annullata; conferma prima dell'annullamento", async () => {
      const { conflictConfirmText } = await import("../src/channels/templates");
      expect(renderNotification("gestore.conflict_ack", { code: "CC-7", stage: "cancelled" }, brand).text).toBe("Prenotazione annullata #CC-7. " + brand.agentName + " avvisa il giocatore.");
      expect(conflictConfirmText("CC-7", { reason: "already_busy" })).toBe("Annullo la prenotazione #CC-7. Motivo per il giocatore: «Già occupato»");
      expect(conflictConfirmText("#CC-7", { reason: "other", details: "Campo allagato" })).toBe("Annullo la prenotazione #CC-7. Motivo per il giocatore: «Campo allagato»");
    });
    it("player.conflict con alternative: il testo libero porta anche il motivo", () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", reason: "other", details: "Torneo aziendale", alternatives: 2 };
      const text = renderNotification("player.conflict", p, brand).text;
      expect(text).toContain("Motivo: Torneo aziendale");
      expect(renderNotification("player.conflict", { ...p, details: null, reason: "closure" }, brand).text).toContain("Motivo: Chiusura");
    });
    it("player.conflict: il taglio a 300 è per punti di codice, mai a metà di una coppia surrogata", () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", reason: "other", details: `${"x ".repeat(100)}${"😀".repeat(200)}` };
      const motivo = renderNotification("player.conflict", p, brand).waTemplate!.bodyParams[3]!;
      expect(Array.from(motivo)).toHaveLength(300);
      expect(motivo).not.toMatch(/\s{2}/);
      expect(motivo.endsWith("😀")).toBe(true);
    });
    it("player.booking_note: testo di sessione senza bottoni e template `note` con codice, luogo, slot e messaggio", () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", text: "  Le docce   oggi non funzionano " };
      const r = renderNotification("player.booking_note", p, brand);
      expect(r.title).toBe("Comunicazione dalla struttura");
      expect(r.text).toBe(
        [
          "Messaggio dalla struttura per la tua partita #CC-7:",
          "«Le docce   oggi non funzionano»",
          "Sporting · Campo 2, sabato 21 novembre alle 18:00 (fino alle 19:30)",
          "La prenotazione resta valida. Se vuoi cambiare qualcosa, scrivimelo.",
        ].join("\n"),
      );
      expect(r.buttons).toEqual([]);
      expect(r.waTemplate).toEqual({
        key: "note",
        bodyParams: ["#CC-7", "Sporting · Campo 2", "sabato 21 novembre alle 18:00 (fino alle 19:30)", "Le docce oggi non funzionano"],
        quickReplies: [],
      });
    });
    it("gestore.booking_cancelled: testo di sessione senza bottoni, template `cancelled` e variabili vocali (Trello #79 S3)", () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", playerName: "Luca Rossi" };
      const r = renderNotification("gestore.booking_cancelled", p, brand);
      expect(r.title).toBe("Prenotazione annullata");
      expect(r.text).toBe(
        [
          "Prenotazione annullata dal giocatore #CC-7",
          "Campo: Sporting · Campo 2",
          "Quando: sabato 21 novembre alle 18:00 (fino alle 19:30)",
          "Giocatore: Luca Rossi",
          "L'orario è di nuovo disponibile in calendario.",
        ].join("\n"),
      );
      expect(r.buttons).toEqual([]);
      expect(r.waTemplate).toEqual({
        key: "cancelled",
        bodyParams: ["#CC-7", "Sporting · Campo 2", "sabato 21 novembre alle 18:00 (fino alle 19:30)", "Luca Rossi"],
        quickReplies: [],
      });
      expect(r.voiceVariables).toMatchObject({ call_mode: "booking_cancelled", call_purpose: "booking_cancelled", booking_code: "C, C, 7", player_name: "Luca Rossi", field_name: "Campo 2" });
      expect(r.voiceVariables.opening_line).toBe(
        "Buongiorno, sono Gaia, l'assistente virtuale di Campo Test. La prenotazione C, C, 7 di Luca Rossi, Campo 2, sabato 21 novembre alle 18:00 (fino alle 19:30), è stata annullata dal giocatore. L'orario è di nuovo disponibile in calendario. Buona giornata.",
      );
    });
    it("gestore.booking_cancelled: apertura vocale senza virgola vuota quando mancano campo e orario", () => {
      const r = renderNotification("gestore.booking_cancelled", { bookingId: CHECK, code: "CC-7", playerName: "Luca Rossi" }, brand);
      expect(r.voiceVariables.opening_line).toBe("Buongiorno, sono Gaia, l'assistente virtuale di Campo Test. La prenotazione C, C, 7 di Luca Rossi è stata annullata dal giocatore. L'orario è di nuovo disponibile in calendario. Buona giornata.");
    });
    it("move.fallback_call: variabili vocali e apertura al gestore (Trello #79/#80 S6b)", () => {
      const p = { ...base, bookingId: CHECK, code: "CC-7", recipientRole: "gestore", counterpartName: "Luca Rossi", newFieldName: "Campo 2", toStartAt: "2026-11-21T19:00:00Z", toEndAt: "2026-11-21T20:30:00Z" };
      const r = renderNotification("move.fallback_call", p, brand);
      expect(r.buttons).toEqual([]);
      expect(r.voiceVariables).toMatchObject({
        call_mode: "move_request",
        call_purpose: "move_request",
        callee_role: "gestore",
        callee_name: "",
        counterpart_name: "Luca Rossi",
        player_name: "Luca Rossi",
        booking_code: "C, C, 7",
        field_name: "Campo 2",
        slot: "sabato 21 novembre alle 18:00 (fino alle 19:30)",
        new_slot: "sabato 21 novembre alle 20:00 (fino alle 21:30)",
        // stesso campo: nessun nuovo campo
        new_field_name: "",
      });
      expect(r.voiceVariables.opening_line).toBe(
        "Buongiorno, sono Gaia, l'assistente virtuale di Campo Test. Luca Rossi chiede di spostare la prenotazione C, C, 7, Campo 2, da sabato 21 novembre alle 18:00 (fino alle 19:30) a sabato 21 novembre alle 20:00 (fino alle 21:30). Va bene?",
      );
      // un altro campo proposto si dice
      expect(renderNotification("move.fallback_call", { ...p, newFieldName: "Campo 3" }, brand).voiceVariables.new_field_name).toBe("Campo 3");
    });
    it("variabili base: le nuove variabili dello spostamento ci sono sempre, vuote fuori dalla richiesta", () => {
      for (const mode of ["inbound", "availability_check", "booking_notice", "booking_cancelled"]) {
        expect(baseVoiceVariables(mode, brand)).toMatchObject({ callee_role: "", callee_name: "", counterpart_name: "", new_slot: "", new_field_name: "" });
      }
      const move = baseVoiceVariables("move_request", brand);
      expect(move.call_purpose).toBe("move_request");
      expect(move.opening_line).toBe(openingLine(brand, "move_request"));
      expect(move.opening_line).toContain("richiesta di spostamento");
    });
    it("player.search_exhausted: data e ora dell'inizio ricerca, payload pex:", () => {
      const t = renderNotification("player.search_exhausted", { searchId: OPT, startAt: "2026-11-21T17:00:00Z" }, brand).waTemplate!;
      expect(t).toEqual({ key: "exhausted", bodyParams: ["sabato 21 novembre alle 18:00"], quickReplies: [`pex:${OPT}`] });
    });
    it("player.search_exhausted: il testo di sessione propone un altro orario", () => {
      const n = renderNotification("player.search_exhausted", { searchId: OPT, startAt: "2026-11-21T17:00:00Z" }, brand);
      expect(n.title).toBe("Nessuna disponibilità");
      expect(n.text).toBe("Non ho trovato campi liberi per la tua ricerca, purtroppo. Se vuoi riproviamo con un altro orario: scrivimelo.");
    });
    it("niente bottoni in uscita (S8): l'invito è a rispondere in parole", () => {
      const opt = renderNotification("player.option_available", base, brand);
      expect(opt.buttons).toEqual([]);
      expect(opt.text).toContain("Lo prenotiamo? Dimmi sì, oppure no e continuo a cercare.");
      expect(opt.text).not.toContain("Apri l'app");
      const conflict = renderNotification("player.conflict", base, brand);
      expect(conflict.text).toContain("\nDimmi sì o no.");
      expect(conflict.text).not.toContain("Apri l'app");
      expect(renderNotification("player.option_lost", base, brand).text).toContain("Se vuoi che cerchi ancora, scrivimelo.");
      // i payload dei template già approvati restano: li filtra il dispatcher per chiave
      expect(opt.waTemplate!.quickReplies).toHaveLength(2);
    });
    it("player.option_lost per una chiusura: riga «Chiuso · motivo» (o «Chiuso») prima dell'invito; l'email cambia solo l'ultima riga", () => {
      const lost = { searchId: OPT, structureName: "Sporting", fieldName: "Campo 1", startAt: "2037-06-01T18:00:00Z", endAt: "2037-06-01T19:30:00Z" };
      const first = renderNotification("player.option_lost", lost, brand).text.split("\n");
      expect(first).toHaveLength(2);
      const withNote = renderNotification("player.option_lost", { ...lost, reason: "closed", closedNote: "Ferie" }, brand);
      const lines = withNote.text.split("\n");
      expect(withNote.title).toBe("Opzione non più disponibile");
      expect(lines).toEqual([first[0], "Chiuso · Ferie", "Se vuoi che cerchi ancora, scrivimelo."]);
      expect(renderNotification("player.option_lost", { ...lost, reason: "closed" }, brand).text.split("\n")[1]).toBe("Chiuso");
      expect(emailTextOf(withNote.text).split("\n")).toEqual([first[0], "Chiuso · Ferie", "Apri l'app per vedere altre disponibilità."]);
    });
    it("push di player.option_lost chiuso: «Chiuso · motivo · struttura · campo» tagliato a 120; senza chiusura la prima riga", () => {
      const lost = { searchId: OPT, structureName: "Sporting", fieldName: "Campo 1", startAt: "2037-06-01T18:00:00Z" };
      const body = (p: Record<string, unknown>) => {
        const r = renderNotification("player.option_lost", p, brand);
        return pushBodyOf("player.option_lost", r, p);
      };
      expect(body({ ...lost, reason: "closed", closedNote: "Ferie" })).toBe("Chiuso · Ferie · Sporting · Campo 1");
      expect(body({ ...lost, reason: "closed" })).toBe("Chiuso · Sporting · Campo 1");
      expect(Array.from(body({ ...lost, reason: "closed", closedNote: "x".repeat(250) })).length).toBe(120);
      expect(body(lost)).toMatch(/^Peccato, quel campo non è più libero/);
    });
    it("email: gli inviti a rispondere diventano «Apri l'app per…»", () => {
      const email = (k: Parameters<typeof renderNotification>[0], p: Record<string, unknown> = base) => emailTextOf(renderNotification(k, p, brand).text);
      expect(email("player.option_available")).toContain("Apri l'app per prenotare.");
      expect(email("player.option_available")).not.toContain("Dimmi sì");
      expect(email("player.conflict")).toContain("Apri l'app per decidere.");
      expect(email("player.option_lost")).toContain("Apri l'app per vedere altre disponibilità.");
      expect(email("player.search_exhausted", { searchId: OPT, startAt: "2026-11-21T17:00:00Z" })).toContain("Apri l'app per riprovare con un altro orario.");
      expect(email("booking.notice", { bookingId: CHECK, code: "CC-1" })).toContain("Per segnalare una variazione apri l'app.");
      expect(email("booking.notice", { bookingId: CHECK, code: "CC-1" })).not.toContain("scrivimelo");
    });
    it("player.conflict annullato: con l'offerta il template è conflictCancelledRetry, senza è conflictCancelled (stessi parametri)", () => {
      const withOffer = renderNotification("player.conflict", { ...base, stage: "cancelled", retryOffer: true }, brand);
      const without = renderNotification("player.conflict", { ...base, stage: "cancelled" }, brand);
      expect(withOffer.waTemplate).toMatchObject({ key: "conflictCancelledRetry", quickReplies: [] }); // senza bookingId nel payload nessun bottone
      expect(without.waTemplate).toMatchObject({ key: "conflictCancelled", quickReplies: [] });
      expect(withOffer.waTemplate!.bodyParams).toEqual(without.waTemplate!.bodyParams);
    });
    it("nessun avviso in uscita ha bottoni, salvo la verifica Sì/No", () => {
      const kinds = ["booking.notice", "check.fallback_call", "player.booked", "player.option_available", "player.option_lost", "player.search_exhausted", "player.conflict", "player.booking_note", "gestore.booking_cancelled"] as const;
      for (const k of kinds) expect(renderNotification(k, { ...base, bookingId: CHECK }, brand).buttons, k).toEqual([]);
      expect(renderNotification("check.request", { checkId: CHECK }, brand).buttons.map((b) => b.id)).toEqual([`chk:${CHECK}:y`, `chk:${CHECK}:n`]);
    });
    it("player.conflict senza alternative: niente domanda sull'alternativa, la proposta di una nuova ricerca; template prenotazione_annullata senza bottoni", () => {
      const withAlt = renderNotification("player.conflict", { ...base, alternatives: 2 }, brand);
      const none = renderNotification("player.conflict", { ...base, alternatives: 0 }, brand);
      expect(withAlt.text).toContain("Vuoi che cerchi un'alternativa con gli stessi vincoli?");
      expect(none.text).not.toContain("Vuoi che cerchi");
      expect(none.text).not.toContain("Apri l'app");
      expect(none.text).toContain("Non ho trovato campi liberi per la tua ricerca, purtroppo. Se vuoi riproviamo con un altro orario: scrivimelo.");
      expect(none.text).toContain("Prenotazione annullata.");
      expect(withAlt.text).toContain("Se rispondi no, la prenotazione viene annullata.");
      expect(withAlt.waTemplate?.key).toBe("conflict");
      expect(none.waTemplate).toMatchObject({ key: "conflictCancelled", quickReplies: [] });
      expect(none.waTemplate!.bodyParams).toEqual(withAlt.waTemplate!.bodyParams);
    });
  });
  it("renders the booking notice with code, field, slot, player and a single action", () => {
    const r = renderNotification(
      "booking.notice",
      {
        bookingId: CHECK,
        code: "CC-1042",
        structureName: "Sporting",
        fieldName: "Campo 2",
        startAt: "2026-11-06T19:30:00Z",
        endAt: "2026-11-06T21:00:00Z",
        player: { firstName: "Luca", lastName: "Rossi", phone: "+393331234567" },
      },
      brand,
    );
    expect(r.title).toBe("Prenotazione effettuata");
    expect(r.text).toContain("#CC-1042");
    expect(r.text).toContain("Campo 2");
    expect(r.text).toContain("20:30");
    expect(r.text).toContain("Luca Rossi");
    expect(r.text).toContain("+393331234567");
    expect(r.text).toContain("Campo Test");
    expect(r.buttons).toEqual([]);
    expect(r.text).toContain("Se devi segnalare una variazione scrivimelo.");
    expect(r.waTemplate!.quickReplies).toEqual([`cfl:${CHECK}`]);
  });
  it("voice variables come from the brand", () => {
    const v = baseVoiceVariables("inbound", brand);
    expect(v.agent_name).toBe("Gaia");
    expect(v.service_name).toBe("Campo Test");
    expect(openingLine(brand)).toContain("Gaia");
    expect(openingLine(brand)).toContain("Campo Test");
  });
  it("opening line depends on the call mode", () => {
    for (const mode of ["inbound", "availability_check", "booking_notice"]) {
      expect(openingLine(brand, mode)).toContain("Gaia");
      expect(openingLine(brand, mode)).toContain("Campo Test");
    }
    expect(openingLine(brand, "inbound")).toContain("aiutarti");
    expect(openingLine(brand, "availability_check")).toContain("libero");
    expect(openingLine(brand, "booking_notice")).toContain("prenotazione");
    expect(baseVoiceVariables("availability_check", brand).opening_line).toBe(openingLine(brand, "availability_check"));
  });
  it("inbound base variables always carry the optional keys as empty strings", () => {
    const v = baseVoiceVariables("inbound", brand);
    for (const k of ["structure_name", "fields_list", "format_fields_list", "field_name", "slot", "question", "booking_code", "player_name", "player_phone"]) {
      expect(v[k]).toBe("");
    }
  });
  it("check.fallback_call fills slot and question", () => {
    const r = renderNotification("check.fallback_call", { structureName: "S", footballType: 5, startAt: "2026-11-06T19:30:00Z" }, brand);
    expect(r.voiceVariables.slot).not.toBe("");
    expect(r.voiceVariables.question).not.toBe("");
    // apertura diretta: saluto + domanda, nessun preambolo
    expect(r.voiceVariables.opening_line).toBe(`Buongiorno, sono Gaia, l'assistente virtuale di Campo Test. ${r.voiceVariables.question}`);
    expect(r.voiceVariables.football_type).toBe("calcio a 5");
    expect(r.voiceVariables.question).toMatch(/^Hai un campo da calcio a 5 libero /);
  });
  it("check.fallback_call in the choose_field phase asks only which field, listing the wanted ones", () => {
    const r = renderNotification(
      "check.fallback_call",
      { structureName: "S", footballType: 5, fieldsList: "Campo 1, Campo 2", phase: "choose_field", startAt: "2026-11-06T19:30:00Z" },
      brand,
    );
    expect(r.voiceVariables.fields_list).toBe("Campo 1, Campo 2");
    expect(r.voiceVariables.question).toMatch(/^Mi avevi detto che un campo da calcio a 5 è libero .*: quale\?$/);
    expect(r.voiceVariables.opening_line).toBe(`Buongiorno, sono Gaia, l'assistente virtuale di Campo Test. ${r.voiceVariables.question}`);
  });
  it("check.fallback_call names the only possible field in the ask phase, so a bare yes needs no follow-up", () => {
    const base = { structureName: "S", footballType: 5, startAt: "2026-11-06T19:30:00Z", endAt: "2026-11-06T21:00:00Z" };
    const r = renderNotification("check.fallback_call", { ...base, singleField: "Campo B" }, brand);
    const slot = r.voiceVariables.slot;
    expect(r.voiceVariables.question).toBe(`Hai libero il Campo B ${slot}?`);
    expect(r.voiceVariables.opening_line).toBe(`Buongiorno, sono Gaia, l'assistente virtuale di Campo Test. ${r.voiceVariables.question}`);
    expect(renderNotification("check.fallback_call", { ...base, singleField: "Arena 1" }, brand).voiceVariables.question).toBe(`Hai libero il campo Arena 1 ${slot}?`);
  });
  it("check.fallback_call in the choose_field phase names the only wanted field", () => {
    const r = renderNotification(
      "check.fallback_call",
      { structureName: "S", footballType: 5, phase: "choose_field", singleField: "Campo B", startAt: "2026-11-06T19:30:00Z" },
      brand,
    );
    expect(r.voiceVariables.question).toMatch(/^Mi avevi detto che un campo da calcio a 5 è libero .*: è il Campo B\?$/);
  });
  it("check.request is about the structure and the format, never a field", () => {
    const r = renderNotification("check.request", { checkId: CHECK, structureName: "Antistadio", footballType: 5, startAt: "2026-11-06T19:30:00Z", endAt: "2026-11-06T21:00:00Z" }, brand);
    expect(r.text).toContain("Nuova richiesta di prenotazione per Antistadio.");
    expect(r.text).toContain("Campo: calcio a 5");
    expect(r.text).toContain("Hai un campo libero?");
    expect(r.buttons.map((b) => b.title)).toEqual(["Sì, libero", "No, occupato"]);
  });
  it("booking.notice carries code, player and the notice opening line", () => {
    const v = renderNotification(
      "booking.notice",
      { bookingId: CHECK, code: "CC-1042", structureName: "S", fieldName: "Campo 2", startAt: "2026-11-06T19:30:00Z", player: { firstName: "Luca", lastName: "Rossi", phone: "+393331234567" } },
      brand,
    ).voiceVariables;
    expect(v.call_mode).toBe("booking_notice");
    expect(v.booking_code).toBe("C, C, 1, 0, 4, 2");
    expect(v.player_name).toBe("Luca Rossi");
    expect(v.player_phone).toBe("+393331234567");
    expect(v.question).toBe("");
    expect(v.opening_line).toBe(
      `Buongiorno, sono Gaia, l'assistente virtuale di Campo Test. Ti avviso di una nuova prenotazione: Luca Rossi ha prenotato Campo 2, ${v.slot}. Codice C, C, 1, 0, 4, 2. È tutto a posto?`,
    );
    // il testo WhatsApp conserva il codice com'è
    expect(renderNotification("booking.notice", { bookingId: CHECK, code: "CC-1042" }, brand).text).toContain("#CC-1042");
  });
  it("booking.notice: le parti vuote dell'apertura saltano senza punteggiatura o spazi doppi", () => {
    const open = (p: Record<string, unknown>) => renderNotification("booking.notice", { bookingId: CHECK, ...p }, brand).voiceVariables.opening_line!;
    const hi = "Buongiorno, sono Gaia, l'assistente virtuale di Campo Test.";
    expect(open({ code: "CC-1042", fieldName: "Campo 2", startAt: "2026-11-06T19:30:00Z" })).toMatch(/^Buongiorno.* Ti avviso di una nuova prenotazione: Campo 2, .+\. Codice C, C, 1, 0, 4, 2\. È tutto a posto\?$/);
    expect(open({ code: "CC-1042", player: { firstName: "Luca" } })).toBe(`${hi} Ti avviso di una nuova prenotazione: Luca. Codice C, C, 1, 0, 4, 2. È tutto a posto?`);
    expect(open({})).toBe(`${hi} Ti avviso di una nuova prenotazione. È tutto a posto?`);
    for (const p of [{}, { code: "CC-1" }, { fieldName: "Campo 2" }]) expect(open(p)).not.toMatch(/\s{2}|,\.|:\./);
  });
  it("spellCode: lettera per lettera, senza # e -", () => {
    expect(spellCode("CC-7K4M")).toBe("C, C, 7, K, 4, M");
    expect(spellCode("#CC-7K4M")).toBe("C, C, 7, K, 4, M");
    expect(spellCode("")).toBe("");
  });
  it("todayForVoice uses the Europe/Rome day", () => {
    expect(todayForVoice(new Date("2026-11-13T23:30:00Z"))).toBe("sabato 14 novembre 2026 (2026-11-14)");
  });
});

const user = { email: "a@b.it", emailVerifiedAt: new Date(), phoneE164: "+393331234567", phoneVerifiedAt: new Date() };
const link = (provider: "telegram" | "whatsapp" | "email", isPrimary = false) => ({
  provider,
  status: "active" as const,
  isPrimary,
  chatId: `${provider}-chat`,
  externalUserId: `${provider}-ext`,
});
const base = (o: Partial<ResolveInput>): ResolveInput => ({ role: "gestore", user, links: [], structure: null, ...o });

describe("checkFieldChoice", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  it("un bottone per campo con id chf:<check>:<ord>, sotto i 64 byte", () => {
    const r = checkFieldChoice({ checkId: id, choices: [{ ord: 1, name: "Campo 1" }, { ord: 2, name: "Campo 2" }] });
    expect(r.text).toBe("Quale campo è libero?");
    expect(r.buttons).toEqual([
      { id: `chf:${id}:1`, title: "Campo 1" },
      { id: `chf:${id}:2`, title: "Campo 2" },
    ]);
    expect(Buffer.byteLength(r.buttons[0]!.id)).toBeLessThanOrEqual(64);
  });
  it("taglia a 20 caratteri e disambigua le collisioni con l'ordinale", () => {
    const long = "Campo centrale coperto";
    const r = checkFieldChoice({ checkId: id, choices: [{ ord: 1, name: `${long} A` }, { ord: 2, name: `${long} B` }, { ord: 3, name: "Altro" }] });
    expect(r.buttons.map((b) => b.title)).toEqual(["…centrale coperto A", "…centrale coperto B", "Altro"]);
    expect(r.buttons.every((b) => b.title.length <= 20)).toBe(true);
    expect(checkFieldChoiceRows({ checkId: id, choices: [{ ord: 1, name: `${long} A` }] })[0]!.title).toBe("Campo centrale coperto A");
  });
});

describe("checkFieldChoice: titoli e contesto", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  it("la seconda riga porta struttura, formato e orario", () => {
    const r = checkFieldChoice({ checkId: id, structureName: "Antistadio", footballType: 5, startAt: "2026-11-20T19:00:00.000Z", endAt: "2026-11-20T20:30:00.000Z", choices: [{ ord: 1, name: "A" }] });
    expect(r.text.split("\n")).toEqual(["Quale campo è libero?", expect.stringMatching(/^Antistadio · calcio a 5 · .+ alle 20:00/)]);
  });
  it("nomi lunghi che differiscono solo in coda restano distinguibili", () => {
    const r = checkFieldChoice({ checkId: id, choices: [{ ord: 1, name: "Campo coperto sul retro numero 1" }, { ord: 2, name: "Campo coperto sul retro numero 2" }] });
    const t = r.buttons.map((b) => b.title);
    expect(new Set(t).size).toBe(2);
    expect(t.every((x) => x.length <= 20 && x.endsWith("numero 1") || x.endsWith("numero 2"))).toBe(true);
  });
});

describe("channel resolution (D2 bis)", () => {
  it("gestore with no verified channel falls back to the verified phone", () => {
    expect(pickChannel(base({}))).toEqual({ channel: "phone", address: "+393331234567" });
  });
  it("gestore uses the structure contact phone when the user has none", () => {
    const r = pickChannel(base({ user: { ...user, phoneVerifiedAt: null }, structure: { preferredChannel: null, contactPhoneE164: "+39061234567" } }));
    expect(r).toEqual({ channel: "phone", address: "+39061234567" });
  });
  it("primary active link wins over the phone", () => {
    expect(pickChannel(base({ links: [link("telegram", true), link("whatsapp")] }))).toEqual({ channel: "telegram", address: "telegram-chat" });
  });
  it("is_primary is the single source: the structure column is only a fallback when no link is primary", () => {
    const s = { preferredChannel: "whatsapp" as const, contactPhoneE164: null };
    expect(pickChannel(base({ links: [link("telegram", true), link("whatsapp")], structure: s }))).toEqual({ channel: "telegram", address: "telegram-chat" });
    expect(pickChannel(base({ links: [link("telegram"), link("whatsapp")], structure: s }))).toEqual({ channel: "whatsapp", address: "whatsapp-chat" });
    expect(pickChannel(base({ links: [link("telegram")], structure: s })).channel).toBe("phone");
  });
  it("email channel needs a verified email", () => {
    expect(pickChannel(base({ links: [link("email", true)] }))).toEqual({ channel: "email", address: "a@b.it" });
    expect(pickChannel(base({ user: { ...user, emailVerifiedAt: null }, links: [link("email", true)] })).channel).toBe("phone");
  });
  it("players never resolve to the phone", () => {
    expect(pickChannel(base({ role: "player" }))).toEqual({ channel: "pwa", address: null });
    expect(pickChannel(base({ role: "player", links: [link("whatsapp", true)] })).channel).toBe("whatsapp");
  });
});

describe("whatsapp code", () => {
  it("has DM-WA- prefix, 16 base32 chars and normalizes with spaces or dashes", () => {
    const code = generateWhatsAppCode();
    expect(code).toMatch(/^DM-WA-([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
    const canon = normalizeWhatsAppCode(code.toLowerCase().replace(/-/g, " "));
    expect(canon).toMatch(/^DMWA[A-Z2-7]{16}$/);
    expect(normalizeWhatsAppCode("ciao")).toBeNull();
    expect(normalizeWhatsAppCode("DM-WA-0000-0000-0000-0000")).toBeNull();
  });
});

describe("email layout", () => {
  it("puts the absolute app logo above the body", async () => {
    const { wrapEmail } = await import("../src/channels/email-layout");
    const html = wrapEmail("<p>ciao</p>", { serviceName: 'C"è', logoUrl: "https://app.example/icons/email-logo.png" });
    expect(html).toMatch(/<img src="https:\/\/app\.example\/icons\/email-logo\.png" width="64" height="64" alt="C&quot;è"/);
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("<p>ciao</p>"));
  });
});

describe("spostamento della partita (Trello #79/#80 S6a)", () => {
  const base = { requestId: CHECK, bookingId: CHECK, code: "CC-7K4M", structureName: "Sporting", fieldName: "Campo 1", startAt: "2026-11-06T19:00:00Z", endAt: "2026-11-06T20:30:00Z" };

  it("gestore.move_request: testo del piano, nessun bottone, template richiesta_spostamento con 5 parametri", () => {
    const r = renderNotification("gestore.move_request", { ...base, counterpartName: "Luca Rossi", toStartAt: "2026-11-06T21:00:00Z", toEndAt: "2026-11-06T22:30:00Z", note: "Posso un'ora dopo?" }, brand);
    expect(r.title).toBe("Richiesta di spostamento");
    expect(r.buttons).toEqual([]);
    const lines = r.text.split("\n");
    expect(lines[0]).toBe("Richiesta di spostamento #CC-7K4M");
    expect(lines).toContain("Da: Luca Rossi");
    expect(lines).toContain("Campo: Sporting · Campo 1");
    expect(lines.some((l) => l.startsWith("Orario attuale: "))).toBe(true);
    expect(lines.some((l) => l.startsWith("Nuovo orario proposto: "))).toBe(true);
    expect(lines).toContain("Messaggio: «Posso un'ora dopo?»");
    expect(lines.at(-1)).toBe("Rispondimi sì o no. Finché non rispondi la prenotazione resta com'è.");
    expect(r.waTemplate).toMatchObject({ key: "moveRequest", quickReplies: [`gmv:${CHECK}:y`, `gmv:${CHECK}:n`] });
    expect(r.waTemplate!.bodyParams).toHaveLength(6);
    expect(r.waTemplate!.bodyParams[1]).toBe("Luca Rossi");
    // sesta variabile: il messaggio; senza messaggio «nessuna», mai «—»
    expect(r.waTemplate!.bodyParams[5]).toBe("Posso un'ora dopo?");
    const noNote = renderNotification("gestore.move_request", { ...base, counterpartName: "Luca Rossi", toStartAt: "2026-11-06T21:00:00Z", toEndAt: "2026-11-06T22:30:00Z" }, brand);
    expect(noNote.waTemplate!.bodyParams[5]).toBe("nessuna");
    expect(renderNotification("gestore.move_request", { ...base, note: "   " }, brand).waTemplate!.bodyParams[5]).toBe("nessuna");
  });

  it("player.move_result: accettata, rifiutata, scaduta; template esito_spostamento con 4 parametri e l'esito in parole", () => {
    const acc = renderNotification("player.move_result", { ...base, outcome: "accepted" }, brand);
    expect(acc.title).toBe("Esito dello spostamento");
    expect(acc.text).toMatch(/^La struttura ha detto sì: partita #CC-7K4M spostata\. Ora giochi .+, Sporting · Campo 1\.$/);
    expect(acc.waTemplate).toMatchObject({ key: "moveResult", quickReplies: [] });
    expect(acc.waTemplate!.bodyParams[1]).toBe("accettata");
    const dec = renderNotification("player.move_result", { ...base, outcome: "declined" }, brand);
    expect(dec.text).toMatch(/^La struttura ha detto no allo spostamento #CC-7K4M, mi dispiace\. La partita resta .+\.$/);
    expect(dec.waTemplate!.bodyParams[1]).toBe("rifiutata");
    const exp = renderNotification("player.move_result", { ...base, outcome: "expired" }, brand);
    expect(exp.text).toMatch(/^La struttura non ha risposto alla richiesta di spostamento #CC-7K4M\. La partita resta .+\.$/);
    expect(exp.waTemplate!.bodyParams[1]).toBe("scaduta senza risposta");
    for (const r of [acc, dec, exp]) {
      expect(r.buttons).toEqual([]);
      expect(r.waTemplate!.bodyParams).toHaveLength(4);
      expect(r.waTemplate!.bodyParams.every((x) => x.length > 0)).toBe(true);
    }
  });
  it("player.move_result della proposta della struttura (requestedBy gestore): ritirata, non più possibile, scaduta; stesso template con l'esito in parole", () => {
    const wd = renderNotification("player.move_result", { ...base, outcome: "withdrawn", requestedBy: "gestore" }, brand);
    expect(wd.title).toBe("Esito dello spostamento");
    expect(wd.text).toMatch(/^La struttura ha ritirato la proposta di spostamento #CC-7K4M\. Non cambia niente: la partita resta .+\.$/);
    expect(wd.waTemplate!.bodyParams[1]).toBe("ritirata dalla struttura");
    const un = renderNotification("player.move_result", { ...base, outcome: "unavailable", requestedBy: "gestore" }, brand);
    expect(un.text).toMatch(/^Lo spostamento #CC-7K4M è saltato: il nuovo orario non è più libero\. La partita resta .+\.$/);
    expect(un.waTemplate!.bodyParams[1]).toBe("non più possibile");
    const ex = renderNotification("player.move_result", { ...base, outcome: "expired", requestedBy: "gestore" }, brand);
    expect(ex.text).toMatch(/^La proposta di spostamento #CC-7K4M è scaduta senza una risposta\. La partita resta .+\.$/);
    expect(ex.waTemplate!.bodyParams[1]).toBe("scaduta senza risposta");
    for (const r of [wd, un, ex]) {
      expect(r.text).not.toContain("\n");
      expect(r.waTemplate).toMatchObject({ key: "moveResult", quickReplies: [] });
      expect(r.waTemplate!.bodyParams).toHaveLength(4);
      expect(r.waTemplate!.bodyParams.every((x) => x.length > 0)).toBe(true);
    }
    // senza requestedBy resta il testo di prima
    expect(renderNotification("player.move_result", { ...base, outcome: "expired" }, brand).text).toMatch(/^La struttura non ha risposto alla richiesta di spostamento/);
  });
  it("player.move_request: stesso campo senza prezzo; altro campo con «Prezzo» e il campo nel nuovo orario; template con 5 parametri (Trello #79/#80 S7)", () => {
    const p = { ...base, counterpartName: "Sporting", toStartAt: "2026-11-06T21:00:00Z", toEndAt: "2026-11-06T22:30:00Z", fromPriceCents: 8000, toPriceCents: 8000, toFieldName: "Campo 1", note: "Serve il campo" };
    const same = renderNotification("player.move_request", p, brand);
    expect(same.title).toBe("Richiesta di spostamento");
    expect(same.buttons).toEqual([]);
    const lines = same.text.split("\n");
    expect(lines[0]).toBe("Sporting chiede di spostare la tua partita #CC-7K4M.");
    expect(lines.find((l) => l.startsWith("Adesso: "))).toContain("Sporting · Campo 1");
    expect(lines.some((l) => l.startsWith("Il prezzo diventa"))).toBe(false);
    expect(lines).toContain("Ti scrivono: «Serve il campo»");
    expect(lines.at(-1)).toBe("Ti va bene? Dimmi sì o no. Finché non rispondi resta tutto com'è.");
    expect(same.waTemplate).toMatchObject({ key: "moveRequestPlayer", quickReplies: [`pmv:${CHECK}:y`, `pmv:${CHECK}:n`] });
    expect(same.waTemplate!.bodyParams).toHaveLength(6);
    expect(same.waTemplate!.bodyParams[1]).toBe("Sporting");
    expect(same.waTemplate!.bodyParams[5]).toBe("Serve il campo");
    expect(renderNotification("player.move_request", { ...base, note: "" }, brand).waTemplate!.bodyParams[5]).toBe("nessuna");
    expect(same.waTemplate!.bodyParams[4]).not.toContain("prezzo");
    const other = renderNotification("player.move_request", { ...p, toFieldName: "Arena", toPriceCents: 9500 }, brand);
    const ol = other.text.split("\n");
    expect(ol.find((l) => l.startsWith("Nuova proposta: "))).toMatch(/, Arena$/);
    expect(ol).toContain("Il prezzo diventa € 95.");
    expect(other.waTemplate!.bodyParams[4]).toMatch(/ · Arena · prezzo € 95$/);
    expect(other.waTemplate!.bodyParams.every((x) => x.length > 0)).toBe(true);
  });

  it("player.move_request con onDecline cancel (#111): stesso testo, solo l'ultima riga cambia; template richiesta_spostamento_annulla con gli stessi 6 parametri e i bottoni pmv", () => {
    const p = { ...base, counterpartName: "Sporting", toStartAt: "2026-11-06T21:00:00Z", toEndAt: "2026-11-06T22:30:00Z", fromPriceCents: 8000, toPriceCents: 8000, toFieldName: "Campo 1", note: "Serve il campo" };
    const keep = renderNotification("player.move_request", { ...p, onDecline: "keep" }, brand);
    const cancel = renderNotification("player.move_request", { ...p, onDecline: "cancel" }, brand);
    expect(cancel.text.split("\n").slice(0, -1)).toEqual(keep.text.split("\n").slice(0, -1));
    expect(cancel.text.split("\n").at(-1)).toBe("Se non accetti, la prenotazione viene annullata. Dimmi sì o no. Finché non rispondi resta tutto com'è.");
    expect(keep.waTemplate!.key).toBe("moveRequestPlayer");
    expect(cancel.waTemplate).toMatchObject({ key: "moveRequestPlayerCancel", quickReplies: [`pmv:${CHECK}:y`, `pmv:${CHECK}:n`] });
    expect(cancel.waTemplate!.bodyParams).toEqual(keep.waTemplate!.bodyParams);
    expect(MOVE_PLAYER_NO_CANCEL_LABEL).toBe("No, annulla");
  });

  it("gestore.move_result declined_cancelled (#111): testo con nome o senza, stato del vecchio orario (busy, closed con nota, open), voce e parametro esito", () => {
    const p = { ...base, playerName: "Luca Rossi", outcome: "declined_cancelled" };
    const open = renderNotification("gestore.move_result", { ...p, oldSlotOutcome: "open" }, brand);
    expect(open.text).toMatch(/^Luca Rossi ha rifiutato lo spostamento #CC-7K4M: la prenotazione di .+ è stata annullata\. L'orario è ora disponibile\.$/);
    expect(renderNotification("gestore.move_result", { ...p, playerName: undefined, oldSlotOutcome: "busy" }, brand).text).toMatch(/^Il giocatore ha rifiutato lo spostamento #CC-7K4M: la prenotazione di .+ è stata annullata\. L'orario è ora occupato da terzi\.$/);
    expect(renderNotification("gestore.move_result", { ...p, oldSlotOutcome: "closed", oldSlotNote: "Ferie" }, brand).text).toMatch(/L'orario è ora chiuso · Ferie\.$/);
    expect(renderNotification("gestore.move_result", { ...p, oldSlotOutcome: "closed" }, brand).text).toMatch(/L'orario è ora chiuso\.$/);
    expect(renderNotification("gestore.move_result", { ...p, oldSlotOutcome: null }, brand).text).toMatch(/L'orario è ora da verificare\.$/);
    expect(open.waTemplate!.bodyParams[1]).toBe("rifiutata, prenotazione annullata");
    expect(open.voiceVariables.opening_line).toContain("Il giocatore ha rifiutato lo spostamento della prenotazione C, C, 7, K, 4, M di Luca Rossi: la prenotazione è stata annullata e l'orario è ora disponibile.");
  });

  it("gestore.move_result: accettata, rifiutata (con l'invito a scrivere), scaduta, non piu' possibile; template esito_spostamento e apertura vocale", () => {
    const p = { ...base, playerName: "Luca Rossi" };
    const dec = renderNotification("gestore.move_result", { ...p, outcome: "declined" }, brand);
    expect(dec.title).toBe("Esito dello spostamento");
    expect(dec.text).toMatch(/^Il giocatore non ha accettato lo spostamento #CC-7K4M\. La prenotazione resta .+\. Se devi annullarla scrivimelo\.$/);
    expect(dec.waTemplate!.bodyParams[1]).toBe("rifiutata");
    const acc = renderNotification("gestore.move_result", { ...p, outcome: "accepted" }, brand);
    expect(acc.text).toMatch(/^Spostamento accettato #CC-7K4M\. La prenotazione ora è .+, Sporting · Campo 1\.$/);
    expect(acc.waTemplate!.bodyParams[1]).toBe("accettata");
    const exp = renderNotification("gestore.move_result", { ...p, outcome: "expired" }, brand);
    expect(exp.text).toMatch(/^Nessuna risposta alla richiesta di spostamento #CC-7K4M\. La prenotazione resta .+\.$/);
    expect(exp.waTemplate!.bodyParams[1]).toBe("scaduta senza risposta");
    const un = renderNotification("gestore.move_result", { ...p, outcome: "unavailable" }, brand);
    expect(un.text).toMatch(/^Lo spostamento #CC-7K4M non è più possibile: il nuovo orario non è più libero\. La prenotazione resta .+\.$/);
    for (const r of [dec, acc, exp, un]) {
      expect(r.buttons).toEqual([]);
      expect(r.waTemplate).toMatchObject({ key: "moveResult", quickReplies: [] });
      expect(r.waTemplate!.bodyParams).toHaveLength(4);
      expect(r.voiceVariables).toMatchObject({ call_mode: "move_result", call_purpose: "move_result", booking_code: "C, C, 7, K, 4, M", player_name: "Luca Rossi" });
      expect(r.voiceVariables.opening_line).toMatch(/^Buongiorno, sono Gaia, l'assistente virtuale di Campo Test\. .+ Buona giornata\.$/);
    }
    expect(dec.voiceVariables.opening_line).toContain("Il giocatore non ha accettato lo spostamento della prenotazione C, C, 7, K, 4, M di Luca Rossi");
    expect(dec.voiceVariables.opening_line).toContain("Se devi annullarla puoi farlo dall'app o scrivendomi.");
    expect(acc.voiceVariables.opening_line).toContain("Il giocatore ha accettato lo spostamento della prenotazione C, C, 7, K, 4, M di Luca Rossi: ora è Campo 1, ");
    expect(baseVoiceVariables("move_result", brand).call_purpose).toBe("move_result");
  });

  it("move.fallback_call al giocatore: apertura «Buongiorno {nome}…» con struttura, orari, campo nuovo e prezzo solo se cambiano", () => {
    const p = { ...base, recipientRole: "player", calleeName: "Luca", counterpartName: "Sporting", toStartAt: "2026-11-06T21:00:00Z", toEndAt: "2026-11-06T22:30:00Z", newFieldName: "Campo 1", priceCents: 8000, toPriceCents: 8000 };
    const same = renderNotification("move.fallback_call", p, brand);
    expect(same.voiceVariables).toMatchObject({ call_mode: "move_request", callee_role: "player", callee_name: "Luca", counterpart_name: "Sporting", player_name: "", new_field_name: "" });
    expect(same.voiceVariables.opening_line).toMatch(/^Buongiorno Luca, sono Gaia, l'assistente virtuale di Campo Test\. Sporting chiede di spostare la tua partita da .+ a .+\. Ti va bene\?$/);
    expect(same.voiceVariables.opening_line).not.toContain("prezzo");
    const campo2 = renderNotification("move.fallback_call", { ...p, newFieldName: "Campo 2" }, brand);
    expect(campo2.voiceVariables.opening_line).toMatch(/ a .+, sul Campo 2\. Ti va bene\?$/);
    const other = renderNotification("move.fallback_call", { ...p, newFieldName: "Arena", toPriceCents: 9500 }, brand);
    expect(other.voiceVariables.new_field_name).toBe("Arena");
    expect(other.voiceVariables.opening_line).toMatch(/ a .+, sul campo Arena\. Il prezzo diventa 95 euro\. Ti va bene\?$/);
    // proposta che annulla se rifiuta (#111): dopo il prezzo, al posto di «Ti va bene?»
    expect(renderNotification("move.fallback_call", { ...p, onDecline: "cancel" }, brand).voiceVariables.opening_line).toMatch(/ a .+\. Se non accetti, la prenotazione viene annullata\. Ti va bene lo spostamento\?$/);
    expect(renderNotification("move.fallback_call", { ...p, newFieldName: "Arena", toPriceCents: 9500, onDecline: "cancel" }, brand).voiceVariables.opening_line).toMatch(/Il prezzo diventa 95 euro\. Se non accetti, la prenotazione viene annullata\. Ti va bene lo spostamento\?$/);
    expect(renderNotification("move.fallback_call", { ...p, onDecline: "keep" }, brand).voiceVariables.opening_line).toMatch(/\. Ti va bene\?$/);
    // senza nome: nessuna virgola vuota
    expect(renderNotification("move.fallback_call", { ...p, calleeName: undefined }, brand).voiceVariables.opening_line).toMatch(/^Buongiorno, sono Gaia/);
  });
  it("player.trial_ended: parametri del template «player_trial_ended»", () => {
    const wa = renderNotification("player.trial_ended", { firstName: "Luca", newPrimary: "telegram", movedFromWhatsApp: true }, brand).waTemplate!;
    expect(wa).toMatchObject({ key: "trialEnded", quickReplies: [] });
    expect(wa.bodyParams.slice(0, 3)).toEqual(["Luca", "Campo Test", "su Telegram"]);
    expect(wa.bodyParams[3]).toMatch(/\/account\/piano$/);
    const app = renderNotification("player.trial_ended", { newPrimary: null, movedFromWhatsApp: true }, brand).waTemplate!;
    expect(app.bodyParams.slice(0, 3)).toEqual(["—", "Campo Test", "nell'app"]);
  });
});

describe("renderForText: collegamenti", () => {
  it("le azioni navigate non escono sui canali di testo; il link interno nel testo resta la sola etichetta", () => {
    const widgets = [{ type: "actions", actions: [{ id: "n", label: "Vedi i piani", variant: "secondary", action: { type: "navigate", target: "/account/piano" } }] }] as never;
    const r = renderForText("Prova [passa al piano Completo](/account/piano) ora. [x](https://evil)", widgets, {});
    expect(r.text).toBe("Prova passa al piano Completo ora. [x](https://evil)");
    expect(r.text).not.toContain("Vedi i piani");
  });
});
