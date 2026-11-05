import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type Structure } from "../api";
import { minutesToTime } from "../format";
import { Card, ErrorBox, ui } from "../ui";

const WEEK = 7 * 24 * 60;

/** Giorno e ora limite per una partita di sabato alle 21:00 con `hours` ore di preavviso. */
export function untilParts(hours: number): { day: number; time: string } {
  const matchAt = 5 * 24 * 60 + 21 * 60; // sabato 21:00 dall'inizio della settimana (lunedì = 0)
  const at = (((matchAt - hours * 60) % WEEK) + WEEK) % WEEK;
  return { day: Math.floor(at / (24 * 60)) + 1, time: minutesToTime(at % (24 * 60)) };
}

/** Tab «Disdette»: una sola soglia per struttura (`cancellationFreeWindowMinutes`). */
export function Cancellation({ structure }: { structure: Structure }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [hours, setHours] = useState(structure.cancellationFreeWindowMinutes == null ? "" : String(structure.cancellationFreeWindowMinutes / 60));
  const n = Number(hours);
  const valid = hours !== "" && Number.isInteger(n) && n >= 0;

  const save = useMutation({
    mutationFn: () => adminApi.setCancellation(structure.id, n, structure.version),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin"] });
      toast(t("adm.cn.saved"));
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) save.mutate();
  };
  const u = valid ? untilParts(n) : null;

  return (
    <Card title={t("adm.cn.title")}>
      <p>{t("adm.cn.lede")}</p>
      <form onSubmit={onSubmit} className={ui.stack}>
        <FieldBox label={t("adm.cn.hours")}>{(id) => <FieldInput id={id} type="number" min="0" step="1" required value={hours} onChange={(e) => setHours(e.target.value)} />}</FieldBox>
        {u && <p>{t("adm.cn.example", { n, until: t("adm.cn.until", { name: t(`adm.day.${u.day}` as CopyKey), when: u.time }) })}</p>}
        {save.isError && <ErrorBox>{errorInfo(save.error).code === "version_conflict" ? t("adm.reg.conflict") : t("adm.reg.invalid")}</ErrorBox>}
        <div className={ui.actions}>
          <ActionButton type="submit" className={ui.compact} disabled={!valid || save.isPending}>
            {t("adm.cn.save")}
          </ActionButton>
        </div>
      </form>
      <InfoNote>{t("adm.cn.note")}</InfoNote>
    </Card>
  );
}
