import type { JournalChapter, JournalEvent, JournalSuggestion } from "./dailyJournal";

export function reviewQuestions(questions: string[] = []) {
  return [...new Set(questions.map(question => question.trim()).filter(Boolean))];
}

export function journalReviewQueue(chapters: JournalChapter[]) {
  const items = [...chapters].sort((a, b) => a.date.localeCompare(b.date)).flatMap(chapter => {
    const suggestions = new Map(chapter.suggestions.map(suggestion => [suggestion.eventId, suggestion]));
    return chapter.events.map((event, index) => {
      const suggestion = suggestions.get(event.id);
      const questions = reviewQuestions(suggestion?.questions);
      return { chapter, event, index, questions, pending: event.status === "uncertain" || questions.length > 0 };
    });
  });
  return { items, pending: items.filter(item => item.pending) };
}

export type JournalReviewItem = ReturnType<typeof journalReviewQueue>["items"][number];

/** Only the selected source line and its context are needed for a rewrite. */
export function singleEventChapter(chapter: JournalChapter, event: JournalEvent): JournalChapter {
  return {
    id: chapter.id, date: chapter.date, title: "", source: event.source, suggestions: [],
    events: [{
      ...event, text: event.source, edited: false, mediaIds: [], routePointId: null,
      localDate: null, localTime: null, timeContext: "",
    }],
  };
}

/** Keep untouched suggestions, including other occurrences of a shared question. */
export function applyJournalReview(
  chapter: JournalChapter, event: JournalEvent, resolveQuestions: boolean, adopted: JournalSuggestion | null,
): JournalChapter {
  const prior = chapter.suggestions.find(s => s.eventId === event.id);
  const questions = resolveQuestions ? [] : reviewQuestions([...(prior?.questions ?? []), ...(adopted?.questions ?? [])]);
  const replacement = adopted ? { ...adopted, background: prior?.background || adopted.background, questions }
    : prior && resolveQuestions ? { ...prior, questions } : null;
  return {
    ...chapter,
    events: chapter.events.map(current => current.id === event.id ? event : current),
    suggestions: !replacement ? chapter.suggestions : prior
      ? chapter.suggestions.map(s => s === prior ? replacement : s)
      : [...chapter.suggestions, replacement],
  };
}
