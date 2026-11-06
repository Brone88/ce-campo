DELETE FROM "auth_methods" WHERE "type" = 'passkey';--> statement-breakpoint
DELETE FROM "verifications" WHERE "kind" = 'webauthn_challenge';--> statement-breakpoint
DROP INDEX "auth_methods_credential_id_uq";--> statement-breakpoint
ALTER TABLE "auth_methods" DROP COLUMN "credential_id";--> statement-breakpoint
ALTER TABLE "auth_methods" DROP COLUMN "public_key";--> statement-breakpoint
ALTER TABLE "auth_methods" DROP COLUMN "counter";--> statement-breakpoint
ALTER TABLE "auth_methods" DROP COLUMN "transports";