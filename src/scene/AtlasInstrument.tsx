import { useEffect, useRef, useState } from "react";
import { motionTokens } from "../motion/tokens";
import openingFrame from "./approach-first.webp?url";
import approach from "./approach.mp4?url";

const { content, instant, journey } = motionTokens.tiers;

// Auth may redirect through a new document in the same tab.
const visitKey = "startrips:approach";
function recentApproach() {
  try {
    const elapsed = Date.now() - Number(sessionStorage.getItem(visitKey));
    return elapsed >= 0 && elapsed < 60_000;
  } catch { return false; }
}
function rememberApproach() {
  try { sessionStorage.setItem(visitKey, String(Date.now())); }
  catch { /* The in-memory guard still covers this document. */ }
}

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
      || connection?.saveData || connection?.effectiveType?.includes("2g") || recentApproach()) return;

    const film = document.createElement("video");
    if (!film.canPlayType('video/mp4; codecs="avc1.64001f"')) return;
    film.muted = true;
    film.playsInline = true;
    film.disablePictureInPicture = true;
    film.disableRemotePlayback = true;
    const shot = document.createElement("div");
    shot.className = "atlas-instrument__shot";
    const still = new Image();
    still.alt = "";
    still.fetchPriority = "high";
    let filmUrl: string | undefined;
    function clear() {
      if (signal.aborted) return;
      events.abort();
      window.clearTimeout(timeout);
      still.removeAttribute("src");
      film.pause();
      film.removeAttribute("src");
      film.load();
      if (filmUrl) URL.revokeObjectURL(filmUrl);
      shot.remove();
    }
    const firstFrameBudget = journey + content;
    const firstFrameDeadline = performance.now() + firstFrameBudget;
    const deadline = firstFrameDeadline + 5 * journey;
    let timeout = window.setTimeout(clear, firstFrameBudget);
    const cancel = () => { rememberApproach(); clear(); };
    for (const name of inputs) {
      window.addEventListener(name, cancel, { capture: true, passive: true, signal });
    }
    film.addEventListener("error", clear, { signal });
    film.addEventListener("ended", clear, { signal });
    // On Safari the first decoded frame can precede playback by a second.
    // Show the matching still immediately, with no late cut back from Earth.
    still.src = openingFrame;
    void still.decode().then(async () => {
      if (signal.aborted || !target.isConnected || performance.now() > firstFrameDeadline) return clear();
      window.clearTimeout(timeout);
      timeout = window.setTimeout(clear, Math.max(0, deadline - performance.now()));
      shot.append(still, film);
      target.appendChild(shot);
      rememberApproach();
      shot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: instant });
      shot.animate([{ transform: "scale(1.10)" }, { transform: "scale(1)" }], {
        duration: 4 * journey, easing: motionTokens.easings.easeOut,
      });
      // One cacheable read avoids sequential WebKit range probes on high-latency links.
      const response = await fetch(approach, { signal });
      if (!response.ok) return clear();
      const clip = await response.blob();
      if (signal.aborted || performance.now() > deadline) return clear();
      filmUrl = URL.createObjectURL(clip);
      film.src = filmUrl;
      await film.play();
      if (signal.aborted || performance.now() > deadline) return clear();
      const duration = (film.duration - film.currentTime) * 1000;
      if (!Number.isFinite(duration) || duration <= content + instant) return clear();
      window.clearTimeout(timeout);
      timeout = window.setTimeout(clear, duration + instant);
      film.className = "is-playing";
      shot.animate([{ opacity: 1 }, { opacity: 0 }], {
        delay: duration - content, duration: content, fill: "forwards",
      });
    }).catch(clear);
    return clear;
  }, [active, login, reduceMotion]);

  return visible || active ? <div className="atlas-instrument" ref={plane} /> : null;
}
