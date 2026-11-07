/** Preferenze del giocatore: scritture mirate che non passano dall'oggetto intero di PUT /me/prefs. */
import { db, schema } from "../db/client";

export interface PlayerHome {
  lat: number;
  lng: number;
  label: string | null;
}

/** Un solo punto di scrittura della posizione: tocca solo home*, updatedAt e, se dato, il raggio (le altre colonne hanno un default). */
export async function setPlayerHome(userId: string, home: PlayerHome | null, radiusKm?: number) {
  const values = {
    ...(radiusKm === undefined ? {} : { radiusKm }),
    homeLat: home?.lat ?? null,
    homeLng: home?.lng ?? null,
    homeLabel: home?.label ?? null,
    updatedAt: new Date(),
  };
  const [row] = await db
    .insert(schema.playerPrefs)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: schema.playerPrefs.userId, set: values })
    .returning();
  return row!;
}
