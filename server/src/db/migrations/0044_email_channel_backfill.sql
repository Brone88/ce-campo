-- Canale email collegato (non principale) per chi ha gia' l'email verificata. Restano fuori: chi ha gia' un link email attivo,
-- chi l'aveva scollegato (link revocato con l'email attuale) e chi ha l'indirizzo attivo su un altro utente.
INSERT INTO "channel_links" ("user_id", "provider", "status", "external_user_id", "chat_id", "is_primary")
SELECT u."id", 'email', 'active', u."email", u."email", false
FROM "users" u
WHERE u."email_verified_at" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "channel_links" l WHERE l."user_id" = u."id" AND l."provider" = 'email' AND l."status" = 'active')
  AND NOT EXISTS (SELECT 1 FROM "channel_links" l WHERE l."user_id" = u."id" AND l."provider" = 'email' AND l."status" = 'revoked' AND l."external_user_id" = u."email")
  AND NOT EXISTS (SELECT 1 FROM "channel_links" l WHERE l."provider" = 'email' AND l."status" = 'active' AND l."external_user_id" = u."email" AND l."service_channel_id" IS NULL);
