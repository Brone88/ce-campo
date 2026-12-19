import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  BuildingComplex,
  CalendarDays,
  ChartColumn,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CirclePlay,
  CreditCard,
  Eye,
  EyeOff,
  Info,
  LoaderCircle,
  LogOut,
  MapPin,
  MessageCircle,
  Mic,
  Pencil,
  Plus,
  Send,
  Settings,
  Star,
  Square,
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
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "selected"
  | "edit"
  | "building"
  | "map-pin"
  | "card"
  | "chart"
  | "settings"
  | "radio-off"
  | "radio-on"
  | "star"
  | "info"
  | "logout"
  | "eye"
  | "eye-off"
  | "play"
  | "mic"
  | "stop"
  | "loader";

const ICONS: Record<IconName, LucideIcon> = {
  plus: Plus,
  calendar: CalendarDays,
  account: UserRound,
  chat: MessageCircle,
  bell: Bell,
  send: Send,
  close: X,
  play: CirclePlay,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  selected: SquareCheck,
  edit: Pencil,
  building: BuildingComplex,
  "map-pin": MapPin,
  card: CreditCard,
  chart: ChartColumn,
  settings: Settings,
  "radio-off": Circle,
  "radio-on": Circle,
  star: Star,
  info: Info,
  logout: LogOut,
  eye: Eye,
  "eye-off": EyeOff,
  mic: Mic,
  stop: Square,
  loader: LoaderCircle,
};

/** Stroke in unità viewBox (24): box × 1,5 / 24; solo invio e matita sono a 1,7. */
const STROKE: Partial<Record<IconName, number>> = { send: 1.7, edit: 1.7 };

/** Icone piene: il radio scelto è lo stesso cerchio del vuoto, riempito (● / ○); «ferma» è un quadrato pieno. */
const FILLED: ReadonlySet<IconName> = new Set<IconName>(["radio-on", "star", "stop"]);

/** Icona decorativa: la larghezza viene dal contesto, l'altezza da aspect-ratio. Colore = currentColor. */
export function Icon({ name }: { name: IconName }) {
  const Glyph = ICONS[name];
  return <Glyph className={styles.icon} strokeWidth={STROKE[name] ?? 1.5} fill={FILLED.has(name) ? "currentColor" : "none"} aria-hidden="true" focusable="false" />;
}
