// Schermata «Come ti contattiamo» (/account/canali): copia senza hook/query di web/src/pages/player/Channels.tsx, montata come PhoneScreen.
import React from "react";
import { Screen } from "../../../web/src/components/Screen/Screen";
import { AppHeader } from "../../../web/src/components/AppHeader/AppHeader";
import { Bell } from "../../../web/src/components/Bell/Bell";
import { BottomNav } from "../../../web/src/components/BottomNav/BottomNav";
import { ActionButton } from "../../../web/src/components/ActionButton/ActionButton";
import { BackLink } from "../../../web/src/components/BackLink/BackLink";
import { useCopy } from "../../../web/src/lib/useCopy";
import styles from "../../../web/src/pages/Page.module.css";
import form from "../../../web/src/pages/player/Form.module.css";
import { C } from "../theme";
import { FPS, clamp, easeOut } from "../anim";
import { Timeline, TEXT } from "../script-giocatore";
import { AppRoot } from "./AppRoot";
import { ChannelGlyph } from "../components/Actors";
import { SCREEN_H, SCREEN_W, VW } from "./PhoneScreen";

const VH = Math.round((VW * SCREEN_H) / SCREEN_W);
const SCALE = SCREEN_W / VW;

const BellButton: React.FC = () => {
  const copy = useCopy();
  return <Bell to="/notifiche" label={copy("player.notifiche.title")} />;
};

export const ChannelsScreen: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const s = TEXT.channelsScreen;
  // la card WhatsApp si evidenzia da `wa.badge`: contorno in 8 frame e un alone che si allarga una volta
  const k = easeOut(clamp((t - tl.wa.badge) / (8 / FPS)));
  const halo = clamp((t - tl.wa.badge) / (12 / FPS));
  return (
    <div style={{ position: "relative", width: SCREEN_W, height: SCREEN_H, overflow: "hidden" }}>
      <AppRoot path="/account/canali" style={{ width: VW, height: VH, transform: `scale(${SCALE})`, transformOrigin: "0 0" }}>
        <div className="app-fit" style={{ width: VW, height: VH }}>
          <Screen header={<AppHeader bell={<BellButton />} />} nav={<BottomNav variant="player" />}>
            <div style={{ zoom: 0.92 }}>
              <BackLink to="/account">{s.back}</BackLink>
              <section>
                <p className={styles.heading}>{s.heading}</p>
                <h1 className={styles.title}>{s.title}</h1>
                <p className={styles.lede}>{s.lede}</p>
              </section>
              <div className={form.form} style={{ marginTop: 10 }}>
                {s.cards.map((c, i) => (
                  <section
                    key={c.kind}
                    className={form.channelCard}
                    style={c.kind === "wa" && k > 0 ? { outline: `3px solid ${C.accent}`, outlineOffset: 2, outlineColor: `rgba(113,139,62,${k})`, boxShadow: halo < 1 ? `0 0 0 ${10 * halo}px rgba(113,139,62,${0.5 * (1 - halo)})` : "none" } : undefined}
                  >
                    <h2 className={form.cardTitle} style={c.kind === "wa" ? { display: "flex", alignItems: "center", gap: 8 } : undefined}>
                      {c.kind === "wa" && <ChannelGlyph kind="wa" size={26} />}
                      {c.name}
                    </h2>
                    <p className={form.status}>{c.status}</p>
                    {"primary" in c && <p className={form.status}>{c.primary}</p>}
                    {"action" in c && (c.full ? <ActionButton>{c.action}</ActionButton> : <ActionButton variant="tertiary">{c.action}</ActionButton>)}
                  </section>
                ))}
              </div>
            </div>
          </Screen>
        </div>
      </AppRoot>
    </div>
  );
};
