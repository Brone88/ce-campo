/**
 * setupFiles: sostituisce i client dei provider con il trasporto fittizio di test/fakes/providers.ts.
 * Il codice sotto test resta quello di produzione; cambia solo cio' che sta oltre il confine HTTP del provider.
 */
import { randomInt } from "node:crypto";
import { beforeEach, vi } from "vitest";
import { sendLimits } from "../../src/channels/verify/send-limits";
import { searchLimits } from "../../src/domain/search-limits";
import { assistantStartFailures, transferFailures, detailRecords, voiceTranscripts, fakeGeocode, fakeReverseGeocode, fakeId, fakeTelegramRef, resetSent, sent, takeFailure } from "../fakes/providers";

vi.mock("../../src/metering/providers/resend", () => ({
  setResendClient: () => undefined,
  async sendEmail(input: { to: string; subject: string; html: string }) {
    takeFailure("email");
    sent.emails.push({ to: input.to, subject: input.subject, html: input.html });
    return { providerRef: fakeId("mail") };
  },
}));

vi.mock("../../src/metering/providers/photon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/metering/providers/photon")>()),
  async geocode(q: string, opts?: { kind?: "address" | "place"; bias?: { lat: number; lng: number } }) {
    takeFailure("geocode");
    return fakeGeocode(q, opts);
  },
  async reverseGeocode(lat: number, lng: number) {
    takeFailure("geocode");
    return fakeReverseGeocode(lat, lng);
  },
}));

vi.mock("../../src/metering/providers/openai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/metering/providers/openai")>()),
  deleteConversation: async (id: string) => {
    sent.deletedConversations.push(id);
    return true;
  },
}));

vi.mock("../../src/metering/providers/telegram", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/metering/providers/telegram")>()),
  async sendMessage(chatId: string, text: string, opts: { keyboard?: { text: string; callback_data: string }[][] } = {}) {
    takeFailure("telegram");
    sent.telegram.push({ chatId, text, keyboard: opts.keyboard });
    return { providerRef: fakeTelegramRef(chatId) };
  },
  async editMessageText(chatId: string, messageId: number, text: string) {
    takeFailure("telegram_edit");
    sent.telegramEdits.push({ chatId, messageId, text });
  },
  sendChatAction: async () => undefined,
  answerCallbackQuery: async () => undefined,
  clearKeyboard: async () => undefined,
}));

vi.mock("../../src/metering/providers/telnyx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/metering/providers/telnyx")>()),
  async sendWhatsAppText(to: string, text: string) {
    takeFailure("whatsapp");
    sent.whatsapp.push({ to, text });
    return { providerRef: fakeId("wa") };
  },
  async sendWhatsAppButtons(to: string, text: string, buttons: { id: string; title: string }[]) {
    takeFailure("whatsapp");
    sent.whatsapp.push({ to, text, buttons });
    return { providerRef: fakeId("wa") };
  },
  async sendWhatsAppTemplate(to: string, t: { name: string; language: string; bodyParams: string[]; quickReplies: string[] }) {
    takeFailure("whatsapp");
    sent.whatsappTemplates.push({ to, name: t.name, language: t.language, params: t.bodyParams, payloads: t.quickReplies });
    return { providerRef: fakeId("wa") };
  },
  async sendWhatsAppList(to: string, text: string, buttonText: string, rows: { id: string; title: string }[]) {
    takeFailure("whatsapp");
    sent.whatsapp.push({ to, text, buttons: rows, list: buttonText });
    return { providerRef: fakeId("wa") };
  },
  async dialCall(to: string, clientState: Record<string, unknown>) {
    takeFailure("call");
    const callControlId = fakeId("call");
    sent.calls.push({ to, clientState, callControlId });
    return { callControlId };
  },
  answerCallWithAssistant: async () => undefined,
  async answerCall(callControlId: string) {
    sent.answers.push(callControlId);
  },
  async transferToAgent(callControlId: string, opts: { callToken: string; from?: string; bridgeOf?: string }) {
    const failure = transferFailures.shift();
    if (failure) throw failure;
    sent.transfers.push({ callControlId, ...opts });
  },
  async speakText(callControlId: string, text: string) {
    sent.speaks.push({ callControlId, text });
  },
  rejectCall: async () => undefined,
  async startAssistant(callControlId: string, dynamicVariables?: Record<string, string>) {
    const failure = assistantStartFailures.shift();
    if (failure) throw failure;
    sent.assistantStarts.push({ callControlId, dynamicVariables });
  },
  async listDetailRecords(type: keyof typeof detailRecords) {
    takeFailure("detail_records");
    return { records: detailRecords[type], truncated: false };
  },
  async listAssistantMessages(callControlId: string) {
    return voiceTranscripts.get(callControlId) ?? null;
  },
  async setOutboundConcurrentCallLimit(profileId: string, limit: number) {
    takeFailure("concurrent_limit");
    sent.concurrentLimits.push({ profileId, limit });
  },
  async hangupCall(callControlId: string) {
    sent.hangups.push(callControlId);
  },
}));

vi.mock("../../src/metering/providers/telnyx-verify", () => ({
  async sendVerification(phone: string) {
    takeFailure("verify");
    sent.verifications.push({ phone, code: randomInt(0, 1_000_000).toString().padStart(6, "0") });
    return { providerRef: fakeId("verify") };
  },
  async checkVerification(phone: string, code: string) {
    takeFailure("verify_check");
    return [...sent.verifications].reverse().find((v) => v.phone === phone)?.code === code;
  },
}));

// le date fisse dei test stanno nel 2037: l'anticipo massimo (90 giorni) lo provano solo i test dedicati, che lo rimettono
searchLimits.horizonDays = 20_000;
// il database di test tiene gli invii di tutti i file e delle esecuzioni precedenti: il tetto globale lo prova solo auth-hardening
sendLimits.phoneGlobalDailyMax = 1_000_000;
sendLimits.phoneNumberDailyMax = 1_000_000;
sendLimits.emailGlobalDailyMax = 1_000_000;

// Un segreto TOTP per file: i file girano in parallelo sullo stesso database e ogni codice admin vale una volta sola.
// `env` si legge all'import del codice sotto test, dopo questo file.
process.env.ADMIN_TOTP_SECRET = Array.from({ length: 32 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[randomInt(32)]).join("");

beforeEach(() => resetSent());
