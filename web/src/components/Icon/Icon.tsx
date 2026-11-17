import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  BuildingComplex,
  CalendarDays,
  ChartColumn,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  MapPin,
  MessageCircle,
  Pencil,
  Plus,
  Send,
  SquareCheck,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import styles from "./Icon.module.css";

export type IconName =
  | "plus"
  | "calendar"
  | "account"
  | "chat"
  | "bell"
  | "send"
  | "close"
  | "arrow-right"
  | "arrow-up"
  | "arrow-down"
  | "chevron-left"
  | "chevron-right"
  | "selected"
  | "edit"
  | "building"
  | "map-pin"
  | "card"
  | "chart";

const ICONS: Record<IconName, LucideIcon> = {
  plus: Plus,
  calendar: CalendarDays,
  account: UserRound,
  chat: MessageCircle,
  bell: Bell,
  send: Send,
  close: X,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  selected: SquareCheck,
  edit: Pencil,
  building: BuildingComplex,
  "map-pin": MapPin,
  card: CreditCard,
  chart: ChartColumn,
};

/** Stroke in unità viewBox (24): il Figma lo dà come box × 1,5 / 24; solo invio e matita sono a 1,7. */
const STROKE: Partial<Record<IconName, number>> = { send: 1.7, edit: 1.7 };

/** Icona decorativa: la larghezza viene dal contesto, l'altezza da aspect-ratio. Colore = currentColor. */
export function Icon({ name }: { name: IconName }) {
  const Glyph = ICONS[name];
  return <Glyph className={styles.icon} strokeWidth={STROKE[name] ?? 1.5} aria-hidden="true" focusable="false" />;
}
