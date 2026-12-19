import { lazy, type ReactElement } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { StubPage } from "./pages/StubPage";
import { PlayerHome } from "./pages/player/Home";
import { StructureCalendar } from "./pages/player/StructureCalendar";
import { SearchDetail } from "./pages/player/SearchDetail";
import { History } from "./pages/player/History";
import { PlayerNotifications } from "./pages/player/Notifications";
import { BookingDetail } from "./pages/player/BookingDetail";
import { MoveRequest } from "./pages/player/MoveRequest";
import { Account } from "./pages/player/Account";
import { Position } from "./pages/player/Position";
import { Prefs } from "./pages/player/Prefs";
import { Channels } from "./pages/player/Channels";
import { Plan } from "./pages/player/Plan";
import { Login } from "./pages/player/Login";
import { Recover } from "./pages/player/Recover";
import { UnlessMaintenance } from "./core/maintenance";
import { Register } from "./pages/player/Register";
import { Verify } from "./pages/player/Verify";
import { AccountDeleted } from "./pages/AccountDeleted";
import { Landing } from "./pages/Landing";
import { Privacy, Terms } from "./pages/Legal";
import type { Access } from "./core/session";
import { GestoreHome } from "./pages/gestore/Home";
import { GestoreNotifications } from "./pages/gestore/Notifications";
import { GestoreCalendar } from "./pages/gestore/Calendar";
import { GestoreRecurring } from "./pages/gestore/Recurring";
import { GestoreAccount } from "./pages/gestore/Account";
import { GestoreStructure } from "./pages/gestore/Structure";
import { GestoreFields } from "./pages/gestore/Fields";
import { GestoreNoticeForm, GestoreNotices } from "./pages/gestore/Notices";
import { GestoreChannels } from "./pages/gestore/Channels";
import { GestoreSecurity } from "./pages/gestore/Security";
import { GestoreSubscription } from "./pages/gestore/Subscription";
import { GestoreRegister } from "./pages/gestore/Register";
import { GestoreVerifiche } from "./pages/gestore/Verifiche";
import { GestoreBookingDetail, GestoreConflictForm, GestoreMoveForm, GestoreNoteForm, GestoreVariationChoice } from "./pages/gestore/BookingDetail";
import { GestoreEventDetail } from "./pages/gestore/EventDetail";

const lazyAdmin = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
// >>> admin
const AdminLogin = lazyAdmin(() => import("./pages/admin/AdminLogin"), "AdminLogin");
const AdminStructures = lazyAdmin(() => import("./pages/admin/AdminStructures"), "AdminStructures");
const AdminWizard = lazyAdmin(() => import("./pages/admin/AdminWizard"), "AdminWizard");
const AdminStructure = lazyAdmin(() => import("./pages/admin/AdminStructure"), "AdminStructure");
const AdminPlayers = lazyAdmin(() => import("./pages/admin/AdminPlayers"), "AdminPlayers");
const AdminReport = lazyAdmin(() => import("./pages/admin/AdminReport"), "AdminReport");
const AdminSettings = lazyAdmin(() => import("./pages/admin/AdminSettings"), "AdminSettings");
// <<< admin

/** Le vecchie route del modulo (D58): stessa pagina, con lo stato di navigazione (`fromDraft`). */
function RedirectToCalendar() {
  return <Navigate to="/prenota/calendario" replace state={useLocation().state} />;
}

export interface AppRoute {
  path: string;
  element: ReactElement;
  /** Guardia (core/session): guest = solo anonimi, any = qualsiasi utente, player/gestore = ruolo. Assente = pubblica. */
  access?: Access;
}

/** Tutte le route della PWA (docs/05-mappa-schermate.md) e dell'admin (docs/06-admin.md). */
export const routes: AppRoute[] = [
  { path: "/", element: <Landing /> },
  { path: "/termini", element: <Terms /> },
  { path: "/privacy", element: <Privacy /> },

  // Giocatore
  { path: "/prenota", element: <PlayerHome />, access: "player" },
  { path: "/prenota/riepilogo", element: <RedirectToCalendar />, access: "player" },
  { path: "/prenota/modulo", element: <RedirectToCalendar />, access: "player" },
  { path: "/prenota/calendario", element: <StructureCalendar />, access: "player" },
  { path: "/prenota/ricerca/:id", element: <SearchDetail />, access: "player" },
  { path: "/notifiche", element: <PlayerNotifications />, access: "player" },
  { path: "/storico", element: <History />, access: "player" },
  { path: "/storico/:bookingId", element: <BookingDetail />, access: "player" },
  { path: "/storico/:bookingId/sposta", element: <MoveRequest />, access: "player" },
  { path: "/account", element: <Account />, access: "player" },
  { path: "/account/canali", element: <Channels />, access: "player" },
  { path: "/account/piano", element: <Plan />, access: "player" },
  { path: "/account/preferenze", element: <Prefs />, access: "player" },
  { path: "/account/posizione", element: <Position />, access: "player" },
  { path: "/accedi", element: <Login />, access: "guest" },
  { path: "/recupera", element: <Recover /> },
  { path: "/account/eliminato", element: <AccountDeleted /> },
  { path: "/registrati", element: <UnlessMaintenance role="player"><Register /></UnlessMaintenance>, access: "guest" },
  { path: "/verifiche", element: <Verify key="wizard" />, access: "player" },
  { path: "/account/verifiche", element: <Verify key="account" context="account" />, access: "player" },

  // Gestore
  { path: "/gestore", element: <GestoreHome />, access: "gestore" },
  { path: "/gestore/notifiche", element: <GestoreNotifications />, access: "gestore" },
  { path: "/gestore/calendario", element: <GestoreCalendar />, access: "gestore" },
  { path: "/gestore/calendario/ricorrenza", element: <GestoreRecurring />, access: "gestore" },
  { path: "/gestore/account", element: <GestoreAccount />, access: "gestore" },
  { path: "/gestore/account/abbonamento", element: <GestoreSubscription />, access: "gestore" },
  { path: "/gestore/account/struttura", element: <GestoreStructure />, access: "gestore" },
  { path: "/gestore/account/campi", element: <GestoreFields />, access: "gestore" },
  { path: "/gestore/account/avvisi", element: <GestoreNotices />, access: "gestore" },
  { path: "/gestore/account/avvisi/nuovo", element: <GestoreNoticeForm />, access: "gestore" },
  { path: "/gestore/account/canali", element: <GestoreChannels />, access: "gestore" },
  { path: "/gestore/account/sicurezza", element: <GestoreSecurity />, access: "gestore" },
  // Registrazione anonima: dopo l'invio ha già una sessione, quindi non usa la guardia «guest»
  { path: "/gestore/registrazione", element: <UnlessMaintenance role="gestore"><GestoreRegister /></UnlessMaintenance> },
  { path: "/gestore/verifiche", element: <GestoreVerifiche />, access: "gestore" },
  { path: "/gestore/prenotazioni/:id", element: <GestoreBookingDetail />, access: "gestore" },
  { path: "/gestore/prenotazioni/:id/variazione", element: <GestoreVariationChoice />, access: "gestore" },
  { path: "/gestore/prenotazioni/:id/variazione/avviso", element: <GestoreNoteForm />, access: "gestore" },
  { path: "/gestore/prenotazioni/:id/variazione/sposta", element: <GestoreMoveForm />, access: "gestore" },
  { path: "/gestore/prenotazioni/:id/variazione/annulla", element: <GestoreConflictForm />, access: "gestore" },
  { path: "/gestore/eventi/:id", element: <GestoreEventDetail />, access: "gestore" },

  // Admin (login separato con TOTP)
  // >>> admin (area amministrativa: web/src/pages/admin)
  { path: "/admin/accesso", element: <AdminLogin /> },
  { path: "/admin", element: <AdminStructures /> },
  { path: "/admin/strutture/nuova", element: <AdminWizard /> },
  { path: "/admin/strutture/:id", element: <AdminStructure /> },
  { path: "/admin/giocatori", element: <AdminPlayers /> },
  { path: "/admin/report", element: <AdminReport /> },
  { path: "/admin/impostazioni", element: <AdminSettings /> },
  // <<< admin

  // Revisione visiva
];
