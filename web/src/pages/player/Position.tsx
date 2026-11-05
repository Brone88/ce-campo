import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HomeInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

const MIN_CHARS = 3;
const DEBOUNCE_MS = 300;

/** «La tua posizione»: ricerca dell'indirizzo (Photon via server) e scelta di un candidato. */
export function Position() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const q = text.trim();
    const id = window.setTimeout(() => setQuery(q.length >= MIN_CHARS ? q : ""), DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [text]);

  const found = useQuery({ queryKey: ["geocode", query], queryFn: () => api.me.geocode(query), enabled: query !== "", staleTime: 60_000, retry: false });

  const save = useMutation({
    mutationFn: (body: HomeInput) => api.me.setHome(body),
    onSuccess: (saved, body) => {
      qc.setQueryData(["me", "prefs"], saved);
      toast(body.home ? t("position.saved") : t("position.removed"));
      navigate("/account");
    },
    onError: () => toast(t("err.generic")),
  });

  const home = prefs.data?.home;
  const results = found.data?.results ?? [];
  const typed = text.trim().length >= MIN_CHARS;
  const status = !typed
    ? t("position.minChars")
    : found.isError
      ? t("position.unavailable")
      : found.isFetching || query === "" || query !== text.trim()
        ? t("position.searching")
        : results.length
          ? t("position.choose")
          : t("position.none");

  return (
    <PlayerFrame>
      <section>
        <h1 className={styles.title}>{t("account.la-tua-posizione")}</h1>
        <p className={styles.lede}>{t("position.lede")}</p>
      </section>

      {home && (
        <div className={form.form}>
          <FieldBox label={t("position.current")} value={home.label ?? ""} />
          <ActionButton variant="secondary" disabled={save.isPending} onClick={() => save.mutate({ home: null })}>
            {t("position.remove")}
          </ActionButton>
        </div>
      )}

      <section className={form.form}>
        <FieldBox label={t("position.addressLabel")}>
          {(id) => (
            <FieldInput id={id} type="text" autoComplete="street-address" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("position.addressPlaceholder")} />
          )}
        </FieldBox>
        <p className={form.hint} role="status">
          {status}
        </p>
        {results.map((r) => (
          <Row
            key={`${r.lat},${r.lng},${r.label}`}
            indicator={t("gestore.home.x-3")}
            title={r.label}
            onSelect={save.isPending ? undefined : () => save.mutate({ home: { lat: r.lat, lng: r.lng, label: r.label } })}
          />
        ))}
      </section>
      <InfoNote>{t("position.note")}</InfoNote>
    </PlayerFrame>
  );
}
