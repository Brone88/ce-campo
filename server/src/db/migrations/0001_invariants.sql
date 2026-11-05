-- Invarianti tecniche (docs/04 §5). Scritte a mano: Drizzle non le esprime.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint

-- Nessuna sovrapposizione di prenotazioni attive sullo stesso campo.
ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_no_overlap"
  EXCLUDE USING gist ("field_id" WITH =, "period" WITH &&)
  WHERE ("status" IN ('BOOKED', 'CONFLICT_REPORTED'));
--> statement-breakpoint

-- Una sola ricerca attiva per utente.
CREATE UNIQUE INDEX "searches_one_active_per_user_uq"
  ON "searches" ("user_id")
  WHERE "status" IN ('SEARCHING', 'OPTIONS_AVAILABLE');
--> statement-breakpoint

-- Single-flight delle verifiche di disponibilita'.
CREATE UNIQUE INDEX "availability_checks_single_flight_uq"
  ON "availability_checks" ("field_id", "start_at")
  WHERE "status" = 'CHECKING';
--> statement-breakpoint

-- Link canale attivi: uno per (provider, utente) e uno per identita' esterna sul canale di servizio.
CREATE UNIQUE INDEX "channel_links_active_user_provider_uq"
  ON "channel_links" ("provider", "user_id")
  WHERE "status" = 'active';
--> statement-breakpoint
CREATE UNIQUE INDEX "channel_links_active_external_uq"
  ON "channel_links" ("provider", COALESCE("service_channel_id", ''), "external_user_id")
  WHERE "status" = 'active' AND "external_user_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "channel_links_primary_per_user_uq"
  ON "channel_links" ("user_id")
  WHERE "is_primary" AND "status" = 'active';
