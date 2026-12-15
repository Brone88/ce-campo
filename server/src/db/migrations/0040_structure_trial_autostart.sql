-- La prova del gestore parte quando la struttura e' attiva e ha un gestore registrato (D61): le strutture gia' cosi' ancora in setup passano in prova ora.
-- Giorni: impostazione admin gestoreTrialDays, altrimenti 30 (GESTORE_TRIAL_DAYS predefinito).
UPDATE structures
SET service_state = 'trial',
    service_state_changed_at = now(),
    trial_started_at = now(),
    trial_ends_at = now() + make_interval(days => COALESCE((SELECT ("values"->>'gestoreTrialDays')::int FROM admin_settings WHERE id = 1), 30))
WHERE status = 'active' AND manager_user_id IS NOT NULL AND service_state = 'setup';
