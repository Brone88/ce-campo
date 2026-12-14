import type { Express } from "express";
import { elevenlabsRouter } from "./elevenlabs";
import { stripeRouter } from "./stripe";
import { telegramRouter } from "./telegram";
import { telnyxAssistantRouter, telnyxVoiceRouter } from "./telnyx-voice";
import { telnyxWhatsappRouter } from "./telnyx-whatsapp";

/**
 * Percorsi pubblici invariati (configurati presso i provider). Ogni router porta il proprio body
 * parser (raw per Telnyx, perche' la firma e' sul body grezzo): montare PRIMA di express.json().
 */
export function mountWebhooks(app: Express) {
  app.use("/webhooks/telegram", telegramRouter);
  app.use("/webhooks/telnyx-whatsapp", telnyxWhatsappRouter);
  app.use("/webhooks/telnyx/assistant", telnyxAssistantRouter);
  app.use("/webhooks/telnyx/voice", telnyxVoiceRouter);
  app.use("/webhooks/elevenlabs", elevenlabsRouter);
  app.use("/webhooks/stripe", stripeRouter);
}
