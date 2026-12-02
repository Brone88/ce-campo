import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { api } from "../../core/api";
import { removePushSubscriptionForLogout } from "../../core/push";
import { useClearSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { ActionButton } from "../ActionButton/ActionButton";
import { Dialog } from "../Dialog/Dialog";
import { InfoNote } from "../InfoNote/InfoNote";
import styles from "./AccountDeletion.module.css";

export type DeletionRole = "giocatore" | "gestore";

/** «Gestione account»: richiesta di eliminazione con conferma. */
export function AccountDeletion({ role, structureName = "" }: { role: DeletionRole; structureName?: string }) {
  const t = useCopy();
  const navigate = useNavigate();
  const clearSession = useClearSession();
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.me.deleteAccount(),
    onSuccess: () => {
      // gestore: l'iscrizione push di questo browser non deve sopravvivere all'account (la chiamata al server può dare 401, il browser si annulla comunque)
      if (role === "gestore") void removePushSubscriptionForLogout();
      clearSession();
      navigate(`/account/eliminato?ruolo=${role}`, { replace: true });
    },
  });
  const close = () => {
    setOpen(false);
    remove.reset();
  };
  const manager = role === "gestore";

  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>{t("account.delete.title")}</h2>
      <p className={styles.text}>{t("account.delete.text")}</p>
      <ActionButton variant="secondary" danger onClick={() => setOpen(true)}>
        {t("account.delete.open")}
      </ActionButton>
      <Dialog
        open={open}
        onClose={close}
        hideClose
        title={t("account.delete.dialogTitle")}
        eyebrow={t(manager ? "account.delete.eyebrow.manager" : "account.delete.eyebrow.player")}
        locked={remove.isPending}
        actions={
          <>
            <ActionButton variant="secondary" disabled={remove.isPending} onClick={close}>
              {t("account.delete.keep")}
            </ActionButton>
            <ActionButton danger disabled={remove.isPending} onClick={() => remove.mutate()}>
              {t("account.delete.confirm")}
            </ActionButton>
          </>
        }
      >
        <div className={styles.paragraphs}>
          {manager ? (
            <>
              {structureName && <p>{t("account.delete.manager.body1", { name: structureName })}</p>}
              <p>{t("account.delete.manager.body2")}</p>
              <p>{t("account.delete.manager.body3")}</p>
            </>
          ) : (
            <>
              <p>{t("account.delete.player.body1")}</p>
              <p>{t("account.delete.player.body2")}</p>
            </>
          )}
          <p className={styles.final}>{t("account.delete.final")}</p>
        </div>
        {remove.isError && (
          <p className={styles.error} role="alert">
            {t("err.generic")}
          </p>
        )}
      </Dialog>
    </section>
  );
}

/** Esito: pagina pubblica `/account/eliminato` (la sessione è già chiusa). */
export function AccountDeletionSent({ role }: { role: DeletionRole }) {
  const t = useCopy();
  return (
    <section className={styles.card}>
      <p className={styles.eyebrow}>{t(role === "gestore" ? "account.delete.eyebrow.manager" : "account.delete.eyebrow.player")}</p>
      <h1 className={styles.sentTitle}>{t("account.delete.sent.title")}</h1>
      <p className={styles.text}>{t("account.delete.sent.text")}</p>
      <ActionButton variant="secondary" to="/accedi">
        {t("account.logout")}
      </ActionButton>
    </section>
  );
}

/** Stato di navigazione con cui il login porta alla home l'avviso di richiesta annullata. */
export const DELETION_CANCELLED_STATE = { notice: "deletion_cancelled" } as const;

/** Solo l'avviso «richiesta annullata», senza la logica dello stato di navigazione. */
export function DeletionCancelledInfo() {
  const t = useCopy();
  return <InfoNote>{t("account.delete.cancelled")}</InfoNote>;
}

export function DeletionCancelledNote() {
  const navigate = useNavigate();
  const location = useLocation();
  // letto una volta sola: lo stato di navigazione si svuota, così l'avviso non torna con un reload o con Indietro
  const [show] = useState(() => (location.state as { notice?: string } | null)?.notice === "deletion_cancelled");
  useEffect(() => {
    if (show) navigate(location.pathname + location.search, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return show ? <DeletionCancelledInfo /> : null;
}
