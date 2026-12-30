import { useEffect, useRef, useState } from "react";
import { parseJournalChapters, type JournalChapter, type JournalEvent, type JournalStatus, type JournalSuggestion } from "./dailyJournal";
import type { DailyJournalClient } from "./dailyJournalApi";
import { applyJournalReview, reviewQuestions, singleEventChapter, type JournalReviewItem } from "./journalReview";
import { JournalOperationStatus } from "./JournalOperationStatus";
import type { Journey } from "./types";

export const journalStatusLabels: Record<JournalStatus, string> = {
  actual: "实际", planned: "计划", cancelled: "取消", uncertain: "待确认",
};

type Props = {
  item: JournalReviewItem;
  position: number;
  total: number;
  journey: Journey;
  client: DailyJournalClient;
  onNext: (chapter?: JournalChapter) => void;
  onExit: () => void;
};

/** One keyed review at a time. Nothing leaves this editor until the member applies it. */
export function JournalAssistant({ item, position, total, journey, client, onNext, onExit }: Props) {
  const { chapter, event } = item;
  const [line, setLine] = useState(event);
  const [resolved, setResolved] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [proposal, setProposal] = useState<JournalSuggestion | null>(null);
  const [adopted, setAdopted] = useState<JournalSuggestion | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const questions = reviewQuestions([...item.questions, ...(adopted?.questions ?? [])]);
  const dirty = line !== event || resolved;
  const last = position === total;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
    return () => request.current?.abort();
  }, []);

  function change(patch: Partial<JournalEvent>) {
    setLine(current => ({ ...current, ...patch }));
    setResolved(false);
    setError("");
  }
  function stop() {
    request.current?.abort();
    request.current = null;
    setPending(false);
    setError("已停止改写，当前正文已保留。");
  }
  async function rewrite() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setProposal(null);
    setError("");
    try {
      const answers = await client.suggest(journey.id, [singleEventChapter(chapter, line)], controller.signal,
        instruction.trim() || "按原文润色，保留时间和细节。");
      if (controller.signal.aborted) return;
      if (answers.length !== 1 || answers[0]?.eventId !== event.id || !answers[0].text?.trim()) {
        throw new Error("没有收到这条记录的改写建议，请重试。");
      }
      setProposal(answers[0]);
    } catch {
      if (!controller.signal.aborted) setError("未能改写这条记录。正文已保留，可以重试或手动编辑。");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }
  function apply() {
    const next = applyJournalReview(chapter, line, resolved, adopted);
    if (!parseJournalChapters([next])) {
      setError(questions.length > 20 ? "这条记录的疑问超过 20 项，请先核实或手动编辑正文。" : "请检查日期、时间和正文长度后再试。");
      return;
    }
    onNext(next);
  }

  return <section className="daily-journal__assistant" aria-label="旅程助手">
    <h2 ref={heading} tabIndex={-1}>旅程助手 <small>{position} / {total}</small></h2>
    <p className="daily-journal__metadata">{chapter.date} · 本章第 {item.index + 1} 条 {chapter.title}</p>
    <blockquote>{event.source}</blockquote>
    {line.status === "uncertain" || questions.length ? <ul className="daily-journal__questions">
      {line.status === "uncertain" ? <li>这件事实际发生了，还是计划或已取消？</li> : null}
      {questions.map(question => <li key={question}>{question}</li>)}
    </ul> : null}
    <fieldset disabled={pending}>
      <div className="daily-journal__line-fields">
        <label>事件状态<select value={line.status} onChange={e => {
          const status = e.target.value as JournalStatus;
          change({ status, routePointId: status === "actual" ? event.routePointId : null });
          setProposal(null);
        }}>{Object.entries(journalStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>当地日期<input type="date" value={line.localDate ?? ""} onChange={e => change({ localDate: e.target.value || null })} /></label>
        <label>当地钟点<input type="time" value={line.localTime ?? ""} onChange={e => change({ localTime: e.target.value || null })} /></label>
      </div>
      {event.routePointId && !line.routePointId ? <p>应用后将解除这条记录与地点的关联。</p> : null}
      {line.status === "actual" && journey.routePoints.length ? <label>实际地点<select value={line.routePointId ?? ""}
        onChange={e => change({ routePointId: e.target.value || null })}>
        <option value="">无 / 待确认</option>
        {journey.routePoints.map(point => <option key={point.id} value={point.id}>{point.label}</option>)}
      </select></label> : null}
      <label>阅读正文<textarea value={line.text} maxLength={200000} onChange={e => change({ text: e.target.value, edited: true })} /></label>
      <label>改写要求（选填）<input type="text" maxLength={300} placeholder="例如，保留钟点，写得更口语些" value={instruction}
        onChange={e => { setInstruction(e.target.value); setProposal(null); }} /></label>
      <button type="button" onClick={() => void rewrite()}>用 AI 改写这条</button>
      <p className="daily-journal__muted">根据这条原文、归章日期、事件状态和要求改写，不发送手改正文。</p>
    </fieldset>
    {pending ? <JournalOperationStatus label="正在改写这条记录…" onStop={stop} /> : null}
    {error ? <p role="alert">{error}</p> : null}
    {proposal ? <div className="daily-journal__proposal" role="status">
      <strong>改写建议</strong>
      <p className="daily-journal__prose">{proposal.text}</p>
      {reviewQuestions(proposal.questions).map(question => <p key={question}>需核实 · {question}</p>)}
      {proposal.text === line.text ? <p>建议与当前正文相同。</p> :
        <button type="button" onClick={() => {
          change({ text: proposal.text, edited: true });
          setAdopted(proposal);
          setProposal(null);
        }}>用建议替换正文</button>}
      <button type="button" onClick={() => setProposal(null)}>保留当前正文</button>
    </div> : null}
    {questions.length ? <label className="daily-journal__resolved"><input type="checkbox" checked={resolved} disabled={pending}
      onChange={e => setResolved(e.target.checked)} />已核实，移除本条的 {questions.length} 项疑问</label> : null}
    <div className="daily-journal__review-actions">
      <button type="button" disabled={pending || !dirty} onClick={apply}>{last ? "应用到预览" : "应用并核对下一条"}</button>
      {!last && !dirty ? <button type="button" disabled={pending} onClick={() => onNext()}>稍后核对</button> : null}
      <button type="button" onClick={onExit}>{dirty ? "放弃本条修改并返回" : "返回预览"}</button>
    </div>
  </section>;
}
