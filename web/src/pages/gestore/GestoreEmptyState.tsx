import { ChatEmptyState } from "../../components/ChatEmptyState/ChatEmptyState";
import { useCopy } from "../../lib/useCopy";

/** Stato vuoto della chat del gestore (#84): stessi testi nella chat grande e in quella fissa. */
export function GestoreEmptyState({ visible, level, className }: { visible: boolean; level?: 1 | 3; className?: string }) {
  const t = useCopy();
  return (
    <ChatEmptyState
      visible={visible}
      level={level}
      className={className}
      eyebrow={t("gestore.home.emptyEyebrow")}
      title={t("gestore.home.emptyTitle")}
      lede={t("gestore.home.emptyLede")}
    />
  );
}
