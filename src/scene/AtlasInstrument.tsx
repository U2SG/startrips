import { useEffect, useRef, useState } from "react";
import { motionTokens } from "../motion/tokens";
import approach from "./approach.mp4?url";

const { content, instant, journey } = motionTokens.tiers;

// The final camera pose of this silent shot matches the transparent ring.
// Never wait for a decoder or ask a signed-in Atlas to download the shot.
export function AtlasInstrument({ login, ready, reduceMotion }: {
  login: boolean;
  ready: boolean;
  reduceMotion: boolean;
}) {
  const active = login && ready;
  const plane = useRef<HTMLDivElement>(null);
  const attempted = useRef(false);
  const [visible, setVisible] = useState(active);
  useEffect(() => {
    if (active || reduceMotion) {
      setVisible(active);
      return;
    }
    if (!visible) return;
    const exit = window.setTimeout(() => setVisible(false), content);
    return () => window.clearTimeout(exit);
  }, [active, reduceMotion, visible]);

  useEffect(() => {
    if (!login || attempted.current) return;
    const events = new AbortController();
    const { signal } = events;
    // Input can precede the WebGL ready callback, especially on a cold page.
    const target = plane.current;
    const interrupt = () => {
      attempted.current = true;
      events.abort();
    };
    const inputs = ["pointerdown", "focusin", "keydown", "wheel", "visibilitychange", "pagehide"];
    if (!target || !active) {
      for (const name of inputs) window.addEventListener(name, interrupt, { capture: true, passive: true, signal });
      return () => events.abort();
    }
    attempted.current = true;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (reduceMotion || document.hidden || navigator.hardwareConcurrency <= 4
      || connection?.saveData || connection?.effectiveType?.includes("2g")) return;

    const film = document.createElement("video");
    if (!film.canPlayType('video/mp4; codecs="avc1.64001f"')) return;
    film.muted = true;
    film.playsInline = true;
    film.disablePictureInPicture = true;
    film.disableRemotePlayback = true;
    function clear() {
      if (signal.aborted) return;
      events.abort();
      window.clearTimeout(timeout);
      film.pause();
      film.removeAttribute("src");
      film.load();
      film.remove();
    }
    let timeout = window.setTimeout(clear, journey);
    for (const name of inputs) {
      window.addEventListener(name, clear, { capture: true, passive: true, signal });
    }
    film.addEventListener("error", clear, { signal });
    film.addEventListener("ended", clear, { signal });
    target.appendChild(film);
    film.src = approach;
    void film.play().then(() => {
      if (signal.aborted) return;
      const duration = (film.duration - film.currentTime) * 1000;
      if (!Number.isFinite(duration) || duration <= content + instant) return clear();
      window.clearTimeout(timeout);
      timeout = window.setTimeout(clear, duration + instant);
      film.className = "is-playing";
      film.animate([
        { opacity: 0 }, { opacity: 1, offset: instant / duration },
        { opacity: 1, offset: 1 - content / duration }, { opacity: 0 },
      ], { duration, fill: "both" });
    }).catch(clear);
    return clear;
  }, [active, login, reduceMotion]);

  return visible || active ? <div className="atlas-instrument" ref={plane} /> : null;
}
