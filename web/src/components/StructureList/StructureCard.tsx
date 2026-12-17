import type { Ref } from "react";
import { CheckField } from "../CheckField/CheckField";
import { FieldVisual } from "../FieldVisual/FieldVisual";
import { Icon } from "../Icon/Icon";
import { NoticeList, type Notice } from "../NoticeList/NoticeList";
import { Row } from "../Row/Row";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import styles from "./StructureList.module.css";

export interface StructureVisual {
  footballType: number;
  photoUrl?: string | null;
}

interface StructureCardProps {
  title: string;
  /** Già composto: [tag, meta]. */
  subtitle?: string;
  visual?: StructureVisual;
  checked: boolean;
  /** Avvisi attivi: in fondo alla scheda, spenti con lei. */
  notices?: Notice[];
  /** Numero d'ordine mostrato sulla scheda; assente = nessun numero (struttura non spuntata). */
  number?: number;
  /** Assente = sola lettura: nessun controllo. */
  controls?: {
    canUp: boolean;
    canDown: boolean;
    onUp: () => void;
    onDown: () => void;
    onToggle: () => void;
    disabled?: boolean;
    /** La spunta non si cambia (struttura bloccata). */
    checkLocked?: boolean;
    upRef?: Ref<HTMLButtonElement>;
    downRef?: Ref<HTMLButtonElement>;
  };
}

/** Scheda di una struttura: la riga con visual (o numero), dettagli, frecce ↑ ↓ e casella. Il riempimento «non attiva» sta solo sulla riga. */
export function StructureCard({ title, subtitle, visual, checked, number, controls, notices }: StructureCardProps) {
  const t = useCopy();
  const lead = visual
    ? { dense: true, visual: <FieldVisual variant="list" footballType={visual.footballType} photoUrl={visual.photoUrl ?? null} order={number} className={cx(!checked && styles.visualOff)} /> }
    : { indicator: number === undefined ? "" : String(number).padStart(2, "0") };
  return (
    <Row
      {...lead}
      title={title}
      subtitle={subtitle}
      muted={!checked}
      withControls={!!controls}
      footer={notices && notices.length > 0 ? <NoticeList notices={notices} max={2} clamp /> : undefined}
      controls={
        controls && (
          <>
            <span className={styles.arrows}>
              <button type="button" ref={controls.upRef} className={styles.arrow} onClick={controls.onUp} disabled={controls.disabled || !controls.canUp} aria-label={t("structures.moveUp", { name: title })}>
                <span className={styles.arrowIcon}>
                  <Icon name="arrow-up" />
                </span>
              </button>
              <button type="button" ref={controls.downRef} className={styles.arrow} onClick={controls.onDown} disabled={controls.disabled || !controls.canDown} aria-label={t("structures.moveDown", { name: title })}>
                <span className={styles.arrowIcon}>
                  <Icon name="arrow-down" />
                </span>
              </button>
            </span>
            <label className={styles.check}>
              <CheckField checked={checked} disabled={controls.disabled || controls.checkLocked} label={title} hideLabel onChange={controls.onToggle} />
            </label>
          </>
        )
      }
    />
  );
}
