import { describe, expect, it } from "vitest";
import { parseJournalChapters, previewJournalImport } from "./dailyJournal";
import { applyJournalReview, journalReviewQueue, singleEventChapter } from "./journalReview";

describe("journal assistant", () => {
  it("queues each unresolved event once in reading order, without assuming a missing time needs review", () => {
    const chapters = previewJournalImport("2027-04-02\n实际：到了。\n也许去看海\n2027-04-01\n计划：散步\n实际：出发", "2027-04-01");
    const first = chapters[1].events[0];
    chapters[1].suggestions = [{ eventId: first.id, text: first.text, background: "", questions: ["去了吗？", " 去了吗？ ", " "] }];
    const { pending } = journalReviewQueue(chapters);
    expect(pending.map(item => item.event.id)).toEqual([first.id, chapters[0].events[1].id]);
    expect(pending[0].questions).toEqual(["去了吗？"]);
    expect(chapters[0].date).toBe("2027-04-02");
  });

  it("only resolves questions on the selected event, retaining the source and other associations", () => {
    const [chapter] = previewJournalImport("2027-04-01\n码头\n海湾", "2027-04-01");
    chapter.suggestions = chapter.events.map(e => ({ eventId: e.id, text: e.text, background: "背景", questions: ["日期？"] }));
    const event = { ...chapter.events[0], status: "actual" as const, text: "到了码头。", edited: true, routePointId: "dock", mediaIds: ["photo"] };
    const adopted = { eventId: event.id, text: event.text, background: "", questions: ["钟点？"] };
    const kept = applyJournalReview(chapter, event, false, adopted);
    expect(kept.suggestions[0].questions).toEqual(["日期？", "钟点？"]);
    const resolved = applyJournalReview(kept, event, true, null);
    expect(resolved.suggestions[0]).toEqual({ ...adopted, background: "背景", questions: [] });
    expect(resolved.events[0]).toEqual(event);
    expect(resolved.events[0].source).toEqual(chapter.events[0].source);
    expect(resolved.suggestions[1]).toEqual(chapter.suggestions[1]);
    expect(journalReviewQueue([resolved]).pending.map(item => item.index)).toEqual([1]);
    expect(chapter.suggestions[0].questions).toEqual(["日期？"]);
    const request = singleEventChapter(resolved, event);
    expect(parseJournalChapters([request])).not.toBeNull();
    expect(JSON.stringify(request)).not.toMatch(/海湾|到了码头|背景|photo|dock/);
  });
});
