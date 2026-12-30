import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewJournalImport } from "../../src/journey/dailyJournal";

const fetcher = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("../config", () => ({ serverConfig: { appOrigin: "https://atlas.test", locationSearchDriver: "disabled" } }));
vi.mock("../authorization/atlas-access", () => ({ requireAtlasAccess: async () => ({ atlas: { id: "atlas" } }) }));
vi.mock("../repositories/daily-journal-repository", () => ({ readDailyJournal: async () => ({ revision: 0, chapters: [] }) }));
vi.mock("../repositories/journey-repository", () => ({ getJourneyForAtlas: vi.fn() }));
vi.mock("../itinerary/journal-model", () => ({
  configuredJournalModel: () => ({ baseUrl: "https://model.example.test/v1", apiKey: "mock", model: "test", timeoutMs: 1000, fetcher }),
}));

const { dailyJournalRoutes } = await import("./daily-journal");
const chapters = previewJournalImport("2027-05-01\n实际：她到了码头。", "2027-05-01");
const event = chapters[0].events[0];
event.text = "手动改写的私有正文";
event.edited = true;
function suggest(instruction: unknown, input = chapters) {
  return dailyJournalRoutes.request("/11111111-1111-4111-8111-111111111111/journal/suggest", {
    method: "POST", headers: { origin: "https://atlas.test", "content-type": "application/json" },
    body: JSON.stringify({ chapters: input, instruction }),
  });
}

describe("journal single-event revision", () => {
  beforeEach(() => { fetcher.mockReset(); });

  it("rejects invalid instructions and ambiguous scope before contacting the provider", async () => {
    for (const instruction of [null, 12, " \t ", "字".repeat(299) + "🚢"]) {
      const response = await suggest(instruction);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "INVALID_JOURNAL_INSTRUCTION", message: expect.stringContaining("300") });
    }
    for (const source of ["2027-05-01", "2027-05-01\n甲\n乙", "2027-05-01\n甲\n2027-05-02\n乙"]) {
      const response = await suggest("精简", previewJournalImport(source, "2027-05-01"));
      expect(response.status).toBe(400);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([undefined, " 简单一些 ", "字".repeat(300)])("keeps the instruction in user data and excludes edited text (case %#)", async instruction => {
    const suggestions = [{ eventId: event.id, text: "到了码头。", questions: [], background: "" }];
    fetcher.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify({ suggestions }) } }] }));
    const response = await suggest(instruction);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ suggestions });
    const body = JSON.parse(fetcher.mock.calls[0][1]!.body as string);
    expect(JSON.parse(body.messages[1].content)).toStrictEqual({
      chapters: [{ date: chapters[0].date, events: [{ eventId: event.id, source: event.source, status: event.status }] }],
      ...(instruction ? { instruction: instruction.trim() } : {}),
    });
    if (instruction) expect(body.messages[0].content).not.toContain(instruction.trim());
  });
});
