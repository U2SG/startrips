import { useEffect, useId, useMemo, useRef } from "react";
import { IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";
import { compactMobileLayoutMarker, useCompactMobileLayout } from "./mobileLayout";
import { AtlasNeedle } from "./AtlasNeedle";
import { nextTimelineStop, timelineScale } from "./globeTimeline";
import type { GlobeTimeCursor } from "./useGlobeTimeCursor";

type TimeDomain = GlobeTimeCursor["timeDomain"];

const KEY_STEP = 0.01;
const PAGE_STEP = 0.1;
const TICK_POSITIONS = [0, 1 / 3, 2 / 3, 1] as const;
const SLIDER_HINT = "刻度间距随记录密度变化，按住 Shift 加方向键跳到相邻的回放节点";

/**
 * #21 Globe Rewind — a minimal time axis shown in globe focus mode. One thin
 * track with date ticks and a cursor; hover/touch reveals the date. The user
 * can scrub (pointer/keyboard) or press play to replay the whole planet from
 * the first dated journey to the latest dated moment.
 */
export function GlobeTimeScrubber({
  cursor,
  playing,
  stops,
  scrub,
  timeDomain,
  play,
  pause,
  seek,
  setScrub,
}: GlobeTimeCursor) {
  // #194: an Atlas control compacts for the product mode, not for a width.
  const compactMobileLayout = useCompactMobileLayout();
  const markInk = useId();
  const scale = useMemo(() => timelineScale(stops), [stops]);
  const marks = useMemo(() => timelineMarks(scale.positions), [scale]);
  const position = scale.positionAt(cursor);
  const releaseScrub = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    if (!releaseScrub.current) return;
    releaseScrub.current();
    releaseScrub.current = null;
    setScrub(null);
  }, [setScrub]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (releaseScrub.current || event.button !== 0 || !event.isPrimary) return;
    pause();
    releaseScrub.current = startSliderScrub(event.currentTarget, event, setScrub, (value) => {
      releaseScrub.current = null;
      seek(value);
    }, scale.pointerAt);
  };

  const takeOver = () => {
    releaseScrub.current?.();
    releaseScrub.current = null;
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const next = cursorForSliderKey(event.key, cursor, event.shiftKey ? stops : undefined);
    if (next === null) return;
    event.preventDefault();
    takeOver();
    seek(next);
  };

  const dateLabel = formatCursorDate(cursor, timeDomain);
  const tickLabels = useMemo(
    () => timelineTickLabels(timeDomain, scale.cursorAt),
    [timeDomain, scale],
  );

  return (
    <div
      className="globe-time-scrubber"
      data-mobile-v2={compactMobileLayoutMarker(compactMobileLayout)}
      data-seeking={scrub !== null || undefined}
      role="group"
      aria-label="时间回溯"
    >
      <button
        type="button"
        className="st-icon-btn globe-time-scrubber__play"
        onClick={() => {
          takeOver();
          if (playing) pause();
          else play();
        }}
        aria-label={playing ? "暂停时间回溯" : "回放我的星球"}
        aria-pressed={playing}
      >
        {playing
          ? <IconPlayerPause size={15} stroke={1.4} aria-hidden="true" />
          : <IconPlayerPlay size={15} stroke={1.4} aria-hidden="true" />}
      </button>
      <div className="globe-time-scrubber__track-wrap">
        <div
          className="globe-time-scrubber__track"
          onPointerDown={onPointerDown}
          onDragStart={(event) => event.preventDefault()}
          onKeyDown={onKeyDown}
          role="slider"
          aria-label="时间轴"
          aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight Shift+ArrowDown Shift+ArrowUp"
          aria-description={SLIDER_HINT}
          title={SLIDER_HINT}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Number((cursor * 100).toFixed(5))}
          aria-valuetext={dateLabel}
          tabIndex={0}
        >
          {marks && (
            <svg className="globe-time-scrubber__marks" viewBox="0 -8 1000 16" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id={markInk} gradientUnits="userSpaceOnUse" x1="0" x2="1000">
                  <stop offset={position} stopColor="currentColor" />
                  <stop offset={position} stopColor="currentColor" stopOpacity=".42" />
                </linearGradient>
              </defs>
              <path d={marks} stroke={`url(#${markInk})`} vectorEffect="non-scaling-stroke" />
            </svg>
          )}
          <span className="globe-time-scrubber__fill" style={{ transform: `scaleX(${position})` }} />
          <span className="globe-time-scrubber__cursor" style={{ left: `${position * 100}%` }}>
            <AtlasNeedle />
          </span>
        </div>
        <div className="globe-time-scrubber__ticks" aria-hidden="true">
          {tickLabels.map((label, index) => (
            <span key={index} style={{ left: `${TICK_POSITIONS[index] * 100}%` }}>{label}</span>
          ))}
        </div>
      </div>
      <span className="globe-time-scrubber__date" aria-hidden="true">{dateLabel}</span>
    </div>
  );
}

/** #522: keep ownership outside the track, even if native capture fails.
 * A release can land beyond the last move. Cancellation has no reliable
 * coordinates, so leave the globe at the last visible preview instead. */
export function startSliderScrub(
  track: HTMLDivElement,
  { pointerId, clientX }: Pick<PointerEvent, "pointerId" | "clientX">,
  preview: (value: number) => void,
  commit: (value: number) => void,
  cursorAt: (position: number, width: number) => number = clampCursor,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const position = (x: number) => {
    const rect = track.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    return cursorAt(clampCursor((x - rect.left) / width), width);
  };
  const release = () => {
    controller.abort();
    if (track.hasPointerCapture(pointerId)) track.releasePointerCapture(pointerId);
  };
  let latest = position(clientX);
  const finish = (event?: PointerEvent) => {
    if (event && event.pointerId !== pointerId) return;
    const value = event?.type === "pointerup" ? position(event.clientX) : latest;
    release();
    commit(value);
  };
  try { track.setPointerCapture(pointerId); } catch { /* window fallback below */ }
  window.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    const value = position(event.clientX);
    if (value === latest) return;
    latest = value;
    preview(latest);
  }, { signal });
  window.addEventListener("pointerup", finish, { signal });
  window.addEventListener("pointercancel", finish, { signal });
  track.addEventListener("lostpointercapture", finish, { signal });
  window.addEventListener("blur", () => finish(), { signal });
  preview(latest);
  return release;
}

/** Group nearby replay moments into one hairline. A single path is cached
 * across seeks. Neither the slider domain nor playback is quantized. */
export function timelineMarks(stops: readonly number[]): string {
  const bins = new Map<number, { x: number; count: number }>();
  for (const stop of stops) {
    if (!(stop >= 0 && stop <= 1)) continue;
    const bin = Math.min(31, Math.floor(stop * 32));
    const mark = bins.get(bin);
    if (mark) mark.count++;
    else bins.set(bin, { x: Math.round(stop * 1000), count: 1 });
  }
  return Array.from(bins.values(), ({ x, count }) => {
    const h = Math.min(7, 3 + Math.floor(Math.log2(count)));
    return `M${x} -${h}V${h}`;
  }).join("");
}

export function cursorForSliderKey(key: string, cursor: number, stops?: readonly number[]): number | null {
  if (stops?.length && (key === "ArrowRight" || key === "ArrowUp")) return nextTimelineStop(stops, cursor) ?? 1;
  if (stops?.length && (key === "ArrowLeft" || key === "ArrowDown")) {
    for (let index = stops.length - 1; index >= 0; index--) {
      if (stops[index] < cursor) return stops[index];
    }
    return 0;
  }
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return clampCursor(cursor - KEY_STEP);
    case "ArrowRight":
    case "ArrowUp":
      return clampCursor(cursor + KEY_STEP);
    case "PageDown":
      return clampCursor(cursor - PAGE_STEP);
    case "PageUp":
      return clampCursor(cursor + PAGE_STEP);
    case "Home":
      return 0;
    case "End":
      return 1;
    default:
      return null;
  }
}

export function formatCursorDate(cursor: number, timeDomain: TimeDomain): string {
  if (!timeDomain) return "暂无日期";
  return formatUtcDate(cursorToTimestamp(cursor, timeDomain));
}

export function timelineTickLabels(timeDomain: TimeDomain, cursorAt = clampCursor): string[] {
  if (!timeDomain) return ["暂无", "—", "—", "日期"];
  const labels = TICK_POSITIONS.map((x) => formatCursorDate(cursorAt(x), timeDomain));
  return labels.map((label, index) => (
    index > 0 && index < labels.length - 1 && (labels[index - 1] === label || labels.at(-1) === label)
      ? "" : label
  ));
}

function cursorToTimestamp(cursor: number, timeDomain: NonNullable<TimeDomain>) {
  const { minTime, maxTime } = timeDomain;
  return Math.round(minTime + clampCursor(cursor) * Math.max(0, maxTime - minTime));
}

function formatUtcDate(timestamp: number) {
  const date = new Date(timestamp);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function clampCursor(value: number) {
  return Math.min(1, Math.max(0, value));
}
