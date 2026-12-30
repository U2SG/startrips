import { journalImportClient, type JournalImportClient } from "./journalImportApi";
import type { DailyJournal, JournalChapter, JournalSuggestion } from "./dailyJournal";
import type { HotelPreview } from "./journalHotels";
import type { Journey } from "./types";
export type DailyJournalClient = {
  importJournal?: JournalImportClient;
  previewHotels?: (id: string, signal: AbortSignal) => Promise<HotelPreview>;
  applyHotels?: (id: string, token: string, signal: AbortSignal) => Promise<{ journal: DailyJournal; journey: Journey }>;
  read: (id: string, signal: AbortSignal) => Promise<DailyJournal>;
  save: (id: string, journal: DailyJournal, signal: AbortSignal, importedChapterIds?: string[]) => Promise<DailyJournal>;
  /** "edited" names how many of the import's chapters changed since; repeat with confirmEdited to drop them too. */
  undoImport?: (id: string, batchId: string, baseRevision: number, confirmEdited: boolean, signal: AbortSignal) => Promise<
    { status: "undone"; journal: DailyJournal; journey: Journey } | { status: "edited"; edited: number }>;
  suggest: (id: string, chapters: JournalChapter[], signal: AbortSignal, instruction?: string) => Promise<JournalSuggestion[]>;
};
async function request(id: string, suffix: string, method: string, body: unknown, signal: AbortSignal) {
  const response = await fetch(`/api/journeys/${encodeURIComponent(id)}/journal${suffix}`, {
    method, signal, credentials: "include", headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => null);
  if (response.status === 409 && payload?.error === "JOURNAL_IMPORT_EDITED" && Number.isSafeInteger(payload.edited)) return payload;
  if (!response.ok) throw new Error(response.status === 409
    ? "手记已在其他页面更新。请保留当前草稿，重新打开后合并。"
    : payload?.message ?? `手记操作失败（${payload?.error ?? response.status}）；草稿仍保留，可手动编辑。`);
  if (!payload) throw new Error("服务器未返回有效手记；草稿仍保留，请稍后重试。");
  return payload;
}
export const dailyJournalClient: DailyJournalClient = {
  importJournal: journalImportClient,
  previewHotels: async (id, signal) => (await request(id, "/hotels/preview", "POST", {}, signal)).preview,
  applyHotels: async (id, token, signal) => request(id, "/hotels/apply", "POST", { token, confirmed: true }, signal),
  read: async (id, signal) => (await request(id, "", "GET", undefined, signal)).journal,
  save: async (id, journal, signal, importedChapterIds) => (await request(id, "", "PUT", { baseRevision: journal.revision, chapters: journal.chapters,
    ...(importedChapterIds?.length ? { importedChapterIds } : {}) }, signal)).journal,
  undoImport: async (id, batchId, baseRevision, confirmEdited, signal) => {
    const result = await request(id, `/imports/${encodeURIComponent(batchId)}/undo`, "POST", { baseRevision, confirmEdited }, signal);
    return result.error === "JOURNAL_IMPORT_EDITED" ? { status: "edited", edited: result.edited } : { status: "undone", journal: result.journal, journey: result.journey };
  },
  suggest: async (id, chapters, signal, instruction) => (await request(id, "/suggest", "POST", { chapters, instruction }, signal)).suggestions,
};
