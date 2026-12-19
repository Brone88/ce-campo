/** Limiti agli invii di codici e link (Trello #155). Nessun import: i test alzano il tetto globale prima di caricare il resto. */
type SendCap = { max: number; windowMs: number };
const HOUR_MS = 3600_000;
export const SEND_DAY_MS = 24 * HOUR_MS;

/** Invii massimi per utente e scopo: rigenerare il codice non azzera all'infinito i 5 tentativi. */
export const SEND_CAPS = {
  phone_otp: [{ max: 5, windowMs: HOUR_MS }, { max: 10, windowMs: SEND_DAY_MS }],
  email_otp: [{ max: 10, windowMs: HOUR_MS }, { max: 20, windowMs: SEND_DAY_MS }],
  reauth_otp: [{ max: 10, windowMs: HOUR_MS }, { max: 20, windowMs: SEND_DAY_MS }],
  password_reset: [{ max: 5, windowMs: HOUR_MS }, { max: 10, windowMs: SEND_DAY_MS }],
} satisfies Record<string, SendCap[]>;

/** SMS di verifica in 24 ore per tutto il servizio: tetto di spesa. */
export const PHONE_GLOBAL_DAILY_MAX = 300;
/** SMS in 24 ore verso lo stesso numero, da qualunque account: nessuno puo' tempestare il telefono di un altro. */
export const PHONE_NUMBER_DAILY_MAX = 10;
/** Quota di un solo account verso lo stesso numero: da solo non esaurisce il tetto qui sopra ai danni del titolare. */
export const PHONE_NUMBER_USER_DAILY_MAX = 4;
/**
 * Email (codici e link) verso indirizzi non verificati, in 24 ore: per tutto il servizio, per indirizzo da qualunque account e per
 * account verso lo stesso indirizzo. Il totale sta sotto le 100 email al giorno del piano gratuito di Resend: si alza col piano. Chi scrive alla propria email verificata non consuma questi tetti e non ne e' fermato.
 */
export const EMAIL_GLOBAL_DAILY_MAX = 60;
export const EMAIL_ADDRESS_DAILY_MAX = 10;
export const EMAIL_ADDRESS_USER_DAILY_MAX = 5;
export const sendLimits = {
  phoneGlobalDailyMax: PHONE_GLOBAL_DAILY_MAX,
  phoneNumberDailyMax: PHONE_NUMBER_DAILY_MAX,
  emailGlobalDailyMax: EMAIL_GLOBAL_DAILY_MAX,
};
