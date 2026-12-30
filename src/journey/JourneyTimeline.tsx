import { IconArrowUpRight } from "@tabler/icons-react";
import { StartripsJourneyCue } from "../brand/StartripsBrandMark";
import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { AtlasNeedle } from "./AtlasNeedle";
import { JourneyTrace } from "./JourneyTrace";
import { groupJourneysByYear } from "./journeyModel";
import type { Journey } from "./types";

type JourneyTimelineProps = {
  journeys: readonly Journey[];
  activeJourneyId: string | null;
  onOpenStory: (journeyId: string) => void;
  /** Absent when the view has no create capability (#200 shared mode). */
  onCreate?: () => void;
};

function routeSummary(journey: Journey) {
  const stops = journey.routePoints.filter((point) => point.isStop);
  if (stops.length > 1) {
    return `${stops[0].label} → ${stops[stops.length - 1].label}`;
  }
  if (stops.length === 1) return stops[0].label;
  return `${journey.routePoints.length} 个途经点`;
}

function mediaSummary(journey: Journey) {
  if (journey.media.length === 0) return "还没有影像";
  return `${journey.media.length} 段媒体`;
}

export function JourneyTimeline({
  journeys,
  activeJourneyId,
  onOpenStory,
  onCreate,
}: JourneyTimelineProps) {
  // Match the rail without reordering the shared playback data.
  const groups = useMemo(() => groupJourneysByYear(journeys).reverse().map(group => ({
    ...group,
    journeys: [...group.journeys].reverse(),
  })), [journeys]);
  const activeCardRef = useRef<HTMLLIElement | null>(null);

  // Bring the active journey into view when the timeline opens, so a selected
  // journey from the globe is never left off-screen in the rail.
  useEffect(() => {
    activeCardRef.current?.scrollIntoView({
      inline: "nearest",
      block: "nearest",
    });
  }, [activeJourneyId]);

  return (
    <section className="journey-timeline" aria-labelledby="journey-timeline-title">
      <header>
        <h2 id="journey-timeline-title">旅程时间线</h2>
        <span>{journeys.length} 段旅程</span>
      </header>
      <div className="journey-timeline__rail">
        {groups.map((group) => (
          <section key={group.year} className="journey-timeline__year" aria-labelledby={`journey-year-${group.year}`}>
            <h3 id={`journey-year-${group.year}`}>{group.year}</h3>
            <ol>
              {group.journeys.map((journey) => (
                <li
                  key={journey.id}
                  ref={journey.id === activeJourneyId ? activeCardRef : undefined}
                  className={`journey-timeline__card${journey.id === activeJourneyId ? " is-active" : ""}`}
                  style={{ "--journey-color": journey.lightColor } as CSSProperties}
                >
                  {/* The hit area covers the whole card and opens the story.
                      The content below is inert so the click never competes
                      with an internal control (#13). */}
                  <button
                    type="button"
                    className="journey-timeline__hit-area"
                    aria-label={`打开旅程：${journey.title}`}
                    title={journey.title}
                    aria-current={journey.id === activeJourneyId || undefined}
                    onClick={() => onOpenStory(journey.id)}
                  />
                  <div className="journey-timeline__content" aria-hidden="true">
                    <span className="journey-timeline__stop">
                      {journey.id === activeJourneyId && <AtlasNeedle />}
                    </span>
                    <time dateTime={journey.startedOn}>{journey.startedOn.slice(5).replace("-", ".")}</time>
                    <strong>{journey.title}</strong>
                    <div className="journey-timeline__caption">
                      <span>{routeSummary(journey)}</span>
                      <small>{mediaSummary(journey)}</small>
                    </div>
                    <JourneyTrace journey={journey} className="journey-timeline__trace" />
                  </div>
                  <button type="button" className="journey-timeline__story" onClick={() => onOpenStory(journey.id)}>打开故事<IconArrowUpRight size={15} stroke={1.35} aria-hidden="true" /></button>
                </li>
              ))}
            </ol>
          </section>
        ))}
        {onCreate ? (
          <button type="button" className="journey-timeline__future" onClick={onCreate}>
            <StartripsJourneyCue size={38} /><strong>下一段旅程</strong><small>下一颗星，等你出发</small>
          </button>
        ) : null}
      </div>
    </section>
  );
}
