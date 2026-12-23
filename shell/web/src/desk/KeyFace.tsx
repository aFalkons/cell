// La faccia di un tasto della Plancia (icona e nome) e lo stato vero del Mac per i tasti che lo mostrano.
import { Icon, type IconName } from "../icons";
import { useAudio } from "./audio";
import { appIconUrl, type Key } from "./deckApi";

/** Icone che un tasto può avere (le stesse dell'interfaccia). */
export const KEY_SYMBOLS: IconName[] = [
  "zap", "play", "pause", "prev", "next", "volume", "volumeOff", "mic", "micOff", "headphones", "music", "monitor", "lock",
  "globe", "terminal", "folder", "agent", "spark", "send", "calendar", "home", "grid", "apps", "branch", "settings",
  "search", "refresh", "external", "book", "note", "checkSquare", "phone", "users", "moon", "sun", "palette", "image",
  "layers", "history", "cpu", "cloud", "cloudSun", "cloudRain", "pin", "crown", "ghost", "diff", "fileCode", "copy",
];
const isSymbol = (n: string): n is IconName => (KEY_SYMBOLS as string[]).includes(n);

export type Live = { icon?: IconName; label?: string; on?: boolean; off?: boolean };

/** Lo stato vero del Mac per i tasti che lo hanno: play/pausa, muto, microfono. */
export function useLive() {
  const { media, volume } = useAudio();
  return (k: Key): Live => {
    const a = k.action;
    if (a.type === "media" && a.what === "toggle" && media?.title) return media.playing ? { icon: "pause", on: true } : { icon: "play" };
    if (a.type === "volume" && a.what === "mute" && volume) return volume.muted ? { icon: "volumeOff", off: true, label: "Muto" } : {};
    if (a.type === "mic" && volume) return volume.inputMuted ? { icon: "micOff", off: true, label: "Mic spento" } : { on: true };
    return {};
  };
}

/** La faccia del tasto: icona grande e nome. La usano la griglia, la Home e l'anteprima dell'editor. */
export function KeyFace({ k, live = {} }: { k: Key; live?: Live }) {
  const ic = k.icon;
  return (
    <>
      <span className="dk-key-icon">
        {live.icon ? (
          <Icon name={live.icon} size={30} />
        ) : ic.kind === "app" ? (
          <img src={appIconUrl(ic.bundleId)} alt="" draggable={false} loading="lazy" />
        ) : ic.kind === "emoji" ? (
          <span className="dk-key-emoji">{ic.text}</span>
        ) : (
          <Icon name={isSymbol(ic.name) ? ic.name : "zap"} size={30} />
        )}
      </span>
      {(live.label ?? k.label) && <span className="dk-key-label">{live.label ?? k.label}</span>}
    </>
  );
}

