/** Violazione di unicita' (23505) sul vincolo `constraint`: il driver pg la espone su `cause` (drizzle) o sull'errore stesso. */
export function isUniqueViolationOn(e: unknown, constraint: string): boolean {
  const x = e as { code?: string; constraint?: string; constraint_name?: string; cause?: { code?: string; constraint?: string; constraint_name?: string } };
  const code = x.cause?.code ?? x.code;
  const name = x.cause?.constraint ?? x.cause?.constraint_name ?? x.constraint ?? x.constraint_name;
  return code === "23505" && name === constraint;
}

export const FIELD_NAME_UQ = "fields_structure_name_uq";
export const PROFILE_NAME_UQ = "player_structure_profiles_name_uq";
