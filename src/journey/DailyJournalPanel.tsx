import { JournalPlaceMedia } from "./JournalPlaceMedia";
import { journalMediaGroups, firstJournalPlaceMediaEvents } from "./journalMedia";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAtlasView } from "./atlasView";
import { useModalFocus } from "./useModalFocus";
import { adoptJournalSuggestions, latestJournalImport, mergeJournalSuggestions, type DailyJournal, type JournalChapter, type JournalEvent, type JournalStatus } from "./dailyJournal";
import type { DailyJournalClient } from "./dailyJournalApi";
import type { Journey, JourneyMediaAsset } from "./types";
import { useReaderReads } from "./journeyReaderMedia";
import "../styles/daily-journal.css";

import type { HotelPreview } from "./journalHotels";
import { createJournalRequestSlot } from "./journalRequest";
import { JournalOperationStatus } from "./JournalOperationStatus";
import { countJournalSourceCharacters, JournalImportControl } from "./JournalImportControl";
import type { JournalImportSession } from "./journalImportSession";
import { JournalReadingView } from "./JournalReadingView";
import { JournalChapterReview, hasJournalReadingSuggestion } from "./JournalChapterReview";

import { JournalAssistant, journalStatusLabels as statusLabels } from "./JournalAssistant";
import { journalReviewQueue } from "./journalReview";

function JournalMedia({ assets }: { assets: JourneyMediaAsset[] }) {
  const { readMedia } = useAtlasView();
  const { reads, expireRead, clearRetry } = useReaderReads(readMedia, assets);
  return <div className="daily-journal__media">{assets.map((asset) => {
    const read = reads[asset.id];
    if (read?.status !== "ready") return <p key={asset.id}>{read?.status === "error" ? "媒体暂时无法读取" : "正在读取媒体…"}</p>;
    const props = { onError: () => expireRead(asset.id), onLoad: () => clearRetry(asset.id) };
    return asset.mimeType.startsWith("image/") ? <img key={asset.id} src={read.read.url} alt={asset.fileName} loading="lazy" {...props} />
      : asset.mimeType.startsWith("video/") ? <video key={asset.id} src={read.read.url} controls preload="metadata" onError={props.onError} /> : null;
  })}</div>;
}

export function DailyJournalPanel({ journey, client, onClose, onJourneyChanged, onJournalChanged }: {
  journey: Journey; client: DailyJournalClient; onClose: () => void;
  onJourneyChanged?: (journey: Journey) => void;
  onJournalChanged?: (journal: DailyJournal) => void;
}) {
  const [saved, setSaved] = useState<DailyJournal | null>(null);
  const [draft, setDraft] = useState<DailyJournal | null>(null);
  const [source, setSource] = useState("");
  const sourceCountId = useId();
  const sourceCharacters = useMemo(() => countJournalSourceCharacters(source), [source]);
  const [busy, setBusy] = useState<string | null>("读取");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [hotels, setHotels] = useState<HotelPreview | null>(null);
  const [fromImport, setFromImport] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  // null: no undo pending; 0: plain confirmation; n: n imported chapters were edited since.
  const [confirmUndo, setConfirmUndo] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState<{ ids: string[]; index: number } | null>(null);
  const reviewTrigger = useRef<string | null>(null);
  const toolbar = useRef<HTMLDivElement | null>(null);
  const requests = useRef(createJournalRequestSlot());
  const importControl = useRef<JournalImportSession | null>(null);
  const requestClose = () => { if (busy === "保存") return; if (draft || source) setConfirmClose(true); else onClose(); };
  const root = useModalFocus<HTMLDivElement>(requestClose);
  useEffect(() => {
    const slot = requests.current;
    const request = slot.begin()!;
    setReview(null); setFromImport(false); setSaved(null); setDraft(null); setHotels(null); setSource("");
    setError(""); setNotice(""); setConfirmClose(false); setConfirmUndo(null); setEditing(false); setBusy("读取");
    client.read(journey.id, request.signal).then((journal) => {
      if (request.current()) setSaved(journal);
    }).catch((e: unknown) => { if (request.current()) setError(e instanceof Error ? e.message : "读取失败"); })
      .finally(() => { if (request.finish()) setBusy(null); });
    return () => slot.cancel();
  }, [client, journey.id, journey.atlasId]);

  async function run(label: string, work: (signal: AbortSignal) => Promise<void>) {
    const request = requests.current.begin();
    if (!request) return;
    setBusy(label); setError(""); setNotice("");
    try { await work(request.signal); }
    catch (e) { if (request.current()) setError(e instanceof Error ? e.message : "操作失败；草稿仍保留。"); }
    finally { if (request.finish()) setBusy(null); }
  }
  async function discardAndClose() {
    if (busy === "保存") return;
    if (importControl.current && !await importControl.current.stop()) return;
    requests.current.cancel(); onClose();
  }
  function searchHotels() {
    return run("检索酒店", async signal => {
      setHotels(null);
      const preview = await client.previewHotels!(journey.id, signal);
      if (!signal.aborted) setHotels(preview);
    });
  }
  function regenerateReading(journal: DailyJournal) {
    return run("重新生成正文", async signal => {
      const generated = await client.suggest(journey.id, journal.chapters, signal);
      if (signal.aborted) return;
      const chapters = mergeJournalSuggestions(journal.chapters, generated);
      const rewritten = adoptJournalSuggestions(chapters).map((chapter, index) => {
        const existing = new Map(journal.chapters[index].suggestions.map(suggestion => [suggestion.eventId, suggestion]));
        return { ...chapter, suggestions: chapter.suggestions.map(suggestion => {
          const prior = existing.get(suggestion.eventId);
          return {
            ...suggestion,
            background: prior?.background || suggestion.background,
            questions: [...new Set([...(prior?.questions ?? []), ...suggestion.questions])].slice(0, 20),
          };
        }) };
      });
      setDraft({ ...journal, chapters: rewritten });
      setEditing(false);
      setNotice("新版正文已生成，可预览并保存。");
    });
  }
  function stopOperation() {
    requests.current.cancel(); setBusy(null); setError(""); setNotice("已停止，原文和草稿已保留。");
  }
  function cancelDraft() {
    requests.current.cancel(); setBusy(null); setDraft(null); setFromImport(false); setEditing(false); setSource(""); setError(""); setNotice("已取消，未保存预览。");
  }
  function updateChapter(id: string, transform: (chapter: JournalChapter) => JournalChapter) {
    setDraft((value) => value ? { ...value, chapters: value.chapters.map((c) => c.id === id ? transform(c) : c) } : value);
  }
  function updateEvent(chapterId: string, eventId: string, patch: Partial<JournalEvent>) {
    updateChapter(chapterId, (c) => ({ ...c, events: c.events.map((e) => e.id === eventId ? { ...e, ...patch, edited: e.edited || patch.text !== undefined } : e) }));
  }
  const latestImport = saved && latestJournalImport(saved.chapters);
  function undoImport(confirmEdited: boolean) {
    if (!saved || !latestImport) return;
    return run("撤销", async signal => {
      const result = await client.undoImport!(journey.id, latestImport.id, saved.revision, confirmEdited, signal);
      if (signal.aborted) return;
      if (result.status === "edited") { setConfirmUndo(result.edited); return; }
      setConfirmUndo(null); setHotels(null); setSaved(result.journal); onJournalChanged?.(result.journal); onJourneyChanged?.(result.journey); setNotice("已撤销这次导入。");
    });
  }
  const queue = useMemo(() => journalReviewQueue(draft?.chapters ?? []), [draft]);
  const item = review && queue.items.find(row => row.event.id === review.ids[review.index]);
  const added = fromImport && draft ? draft.chapters.filter(c => !saved?.chapters.some(old => old.id === c.id)) : [];
  useLayoutEffect(() => {
    if (review || !reviewTrigger.current) return;
    const target = root.current?.querySelector<HTMLButtonElement>('[data-review-id="' + CSS.escape(reviewTrigger.current) + '"]') ?? toolbar.current;
    target?.focus();
    reviewTrigger.current = null;
  }, [review, root]);
  function startReview(ids: string[], trigger = "queue") {
    reviewTrigger.current = trigger;
    setNotice(""); setError("");
    setReview({ ids, index: 0 });
  }
  function nextReview(chapter?: JournalChapter) {
    if (!review) return;
    if (chapter) updateChapter(chapter.id, () => chapter);
    const index = review.index + 1;
    setReview(index < review.ids.length ? { ...review, index } : null);
  }
  const ordered = draft?.chapters.map((c, index) => ({ c, index })).sort((a, b) => a.c.date.localeCompare(b.c.date) || a.index - b.index) ?? [];
  const visual = journey.media.filter((m) => /^(image|video)\//.test(m.mimeType));
  const firstPlaceMedia = firstJournalPlaceMediaEvents(ordered.flatMap(({ c }) => c.events), visual);
  return <div className="daily-journal" role="dialog" aria-modal="true" aria-label="导入手记" ref={root} tabIndex={-1}>
    <header><h1>导入手记</h1><button disabled={busy === "保存"} onClick={requestClose}>返回旅程</button></header>
    {confirmClose ? <div role="alert" className="daily-journal__confirm"><p>当前有未保存内容，离开会丢弃草稿。</p><div className="daily-journal__confirm-actions"><button onClick={() => setConfirmClose(false)}>继续编辑</button><button className="is-destructive" disabled={busy === "保存"} onClick={() => { void discardAndClose(); }}>丢弃并返回</button></div></div> : null}
    {error ? <p role="alert">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
    {busy && busy !== "导入" ? <JournalOperationStatus label={`正在${busy}…`} onStop={busy === "保存" || busy === "读取" || busy === "撤销" ? undefined : stopOperation} /> : null}
    {saved ? <>
      <section className="daily-journal__import" aria-label="原文导入">
        <label>原始流水账<textarea aria-describedby={sourceCountId} value={source} maxLength={200000} placeholder="粘贴整份游记，AI 会识别日期、钟点与事件状态。" disabled={!!busy || !!draft} onChange={(e) => setSource(e.target.value)} /></label>
        <p id={sourceCountId} className="daily-journal__source-count">原文 {sourceCharacters.toLocaleString("zh-CN")} 字符</p>
        <JournalImportControl client={client.importJournal}
          input={{ journeyId: journey.id, atlasId: journey.atlasId, source, fallbackDate: journey.startedOn }}
          disabled={!!draft || (!!busy && busy !== "导入")} control={importControl}
          onBusy={value => setBusy(current => value ? "导入" : current === "导入" ? null : current)}
          onPreview={preview => {
            if (preview.revision !== saved.revision) { setError("手记已更新，请保留原文，重新打开后导入。"); return false; }
            setDraft(preview); setEditing(false); setHotels(null); setFromImport(true); setError(""); setNotice(""); return true;
          }} />
      </section>
      <div className="daily-journal__saved-actions">
        {!draft && saved.chapters.length > 0 ? <button disabled={!!busy || !!hotels} onClick={() => { setDraft(structuredClone(saved)); setEditing(true); }}>编辑已有手记</button> : null}
        {!draft && !source && saved.chapters.some(chapter => chapter.events.length > 0) ? (
          <button disabled={!!busy || !!hotels} onClick={() => void regenerateReading(saved)}>用 AI 重写正文</button>
        ) : null}
        {!draft && !source && latestImport && client.undoImport ? <button disabled={!!busy || confirmUndo !== null} onClick={() => setConfirmUndo(0)}>撤销这次导入</button> : null}
        {!draft && latestImport && confirmUndo !== null ? <div role="alert" className="daily-journal__confirm">
          <p>{confirmUndo ? `其中 ${confirmUndo} 章导入后有修改，撤销会一并丢失。` : `撤销这次导入会移除 ${latestImport.chapters} 章。`}</p>
          <div className="daily-journal__confirm-actions">
            <button disabled={!!busy} onClick={() => setConfirmUndo(null)}>取消</button>
            <button className="is-destructive" disabled={!!busy} onClick={() => void undoImport(confirmUndo > 0)}>确认撤销</button>
          </div>
        </div> : null}
        {!draft && !source && saved.chapters.length > 0 && client.previewHotels && client.applyHotels ? <section aria-label="酒店工具导入">
          <button disabled={!!busy} onClick={() => void searchHotels()}>用 AI 查找已入住酒店</button>
          {hotels ? <><ul>{hotels.hotels.map(h => <li key={h.eventId}><strong>{h.label}</strong> · {h.context}<p>原文：{h.evidence}</p><span>{h.existingPointId ? "复用已有地点" : "新增地点"}</span></li>)}</ul>
            {hotels.questions.map((q, i) => <p key={i}>{q}</p>)}
            {!hotels.hotels.length ? <p>没有可可靠确认的住宿地点；未写入。</p> : null}
            <button disabled={!!busy || !hotels.hotels.length} onClick={() => run("保存", async signal => {
              const result = await client.applyHotels!(journey.id, hotels.token, signal);
              if (!signal.aborted) { setSaved(result.journal); onJournalChanged?.(result.journal); setHotels(null); onJourneyChanged?.(result.journey); setNotice("酒店地点及手记关联已保存。"); }
            })}>确认批量添加及关联</button>
            <button disabled={busy === "保存"} onClick={() => { requests.current.cancel(); setBusy(null); setHotels(null); }}>取消酒店预览</button>
          </> : null}
        </section> : null}
      </div>
      {review && item ? <JournalAssistant key={item.event.id} item={item} position={review.index + 1}
        total={review.ids.length} journey={journey} client={client} onNext={nextReview} onExit={() => setReview(null)} /> : null}
      {draft && !item ? <div className="daily-journal__toolbar" ref={toolbar} tabIndex={-1}>
        <div className="daily-journal__review-summary">
          <div>
            <strong>旅程助手</strong>
            {fromImport ? <p>{added.length ? `本次新增 ${added.length} 章 · ${added.reduce((count, c) => count + c.events.length, 0)} 条记录` : "本次预览没有新增章节"}</p> : null}
            <p role="status">整篇共 {queue.items.length} 条记录 · {queue.pending.length ? `${queue.pending.length} 条待核对` : "没有待核对的记录"}</p>
          </div>
          {queue.pending.length ? <button disabled={!!busy} data-review-id="queue" onClick={() => startReview(queue.pending.map(row => row.event.id))}>逐条核对</button> : null}
        </div>
        <strong>未保存预览</strong>
        <button disabled={!!busy} aria-pressed={editing} onClick={() => setEditing(value => !value)}>{editing ? "返回阅读" : "编辑预览"}</button>
        {fromImport && draft.chapters.some(chapter => chapter.events.length > 0) ? (
          <button disabled={!!busy} onClick={() => void regenerateReading(draft)}>用 AI 重写正文</button>
        ) : null}
        <button disabled={!!busy} onClick={() => run("保存", async (signal) => {
          const imported = fromImport ? added.map(c => c.id) : undefined;
          const result = await client.save(journey.id, draft, signal, imported);
          if (!signal.aborted) { setSaved(result); onJournalChanged?.(result); setDraft(null); setEditing(false); setSource(""); setNotice("手记已保存。"); setFromImport(false); }
        })}>确认保存</button>
        <button disabled={busy === "保存"} onClick={cancelDraft}>取消预览</button>
      </div> : null}
      {item ? null : draft && editing ? <>
      <nav aria-label="手记日期目录">{ordered.map(({ c }) => <a key={c.id} href={`#journal-${c.id}`}>{c.date} {c.title}</a>)}</nav>
      {ordered.map(({ c }) => <article key={c.id} id={`journal-${c.id}`}>
        <h2>{c.date} {c.title}</h2>
        {draft ? <fieldset disabled={!!busy}><label>章节日期<input type="date" value={c.date} onChange={(e) => updateChapter(c.id, (v) => ({ ...v, date: e.target.value }))} /></label><label>章节标题<input value={c.title} maxLength={200} onChange={(e) => updateChapter(c.id, (v) => ({ ...v, title: e.target.value }))} /></label></fieldset> : null}
        {draft ? <button disabled={!!busy} onClick={() => setDraft((value) => value ? { ...value, chapters: value.chapters.filter((chapter) => chapter.id !== c.id) } : value)}>从预览移除此章</button> : null}
        <details><summary tabIndex={0}>原始记录</summary><pre>{c.source}</pre></details>
        <JournalChapterReview chapter={c} />
        {c.events.map((event, index) => {
          const suggestion = c.suggestions.find((s) => s.eventId === event.id);
          const eventMedia = journalMediaGroups(event, visual);
          return <section key={event.id} className="daily-journal__event" aria-label={`事件 ${index + 1}`}>
            <p className="daily-journal__metadata">{statusLabels[event.status]}{event.localDate ? ` · ${event.localDate}` : ""}{event.localTime ? ` · ${event.localTime} ${event.timeContext}` : ""}</p>
            <button disabled={!!busy} data-review-id={`event-${event.id}`} onClick={() => startReview([event.id], `event-${event.id}`)}>请助手修改这条</button>
            {draft ? <fieldset disabled={!!busy}>
              <label>阅读正文<textarea aria-label="阅读正文" value={event.text} maxLength={200000} onChange={(e) => updateEvent(c.id, event.id, { text: e.target.value })} /></label>
              <label>事件状态<select aria-label="事件状态" value={event.status} onChange={(e) => updateEvent(c.id, event.id, { status: e.target.value as JournalStatus, routePointId: null })}>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <details><summary tabIndex={0}>时间、地图点与照片（选填）</summary>
              <label>事件当地日期（可空，与归章日期分开）<input type="date" value={event.localDate ?? ""} onChange={(e) => updateEvent(c.id, event.id, { localDate: e.target.value || null })} /></label>
              <label>原文明确的当地钟点（可空）<input type="time" value={event.localTime ?? ""} onChange={(e) => updateEvent(c.id, event.id, { localTime: e.target.value || null })} /></label>
              <label>时间背景<input value={event.timeContext} maxLength={200} onChange={(e) => updateEvent(c.id, event.id, { timeContext: e.target.value })} /></label>
              <label>已确认的实际地点<select aria-label="已确认的实际地点" disabled={event.status !== "actual"} value={event.routePointId ?? ""} onChange={(e) => updateEvent(c.id, event.id, { routePointId: e.target.value || null })}><option value="">无 / 待确认</option>{journey.routePoints.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
              {event.mediaIds.length ? <button type="button" onClick={() => updateEvent(c.id, event.id, { mediaIds: [] })}>清除手动照片或视频关联</button> : null}
              {visual.length ? <label>额外关联照片或视频（可多选）<select aria-label="关联照片或视频（可多选）" multiple value={event.mediaIds} onChange={(e) => updateEvent(c.id, event.id, { mediaIds: Array.from(e.target.selectedOptions, (option) => option.value) })}>{visual.map((m) => <option key={m.id} value={m.id}>{m.fileName}</option>)}</select></label> : null}
              </details>
            </fieldset> : <p className="daily-journal__prose">{event.text}</p>}
            {eventMedia.manual.length ? <div><p>手动关联的照片/视频</p><JournalMedia assets={visual.filter(m => eventMedia.manual.includes(m.id))} /></div> : null}
            {eventMedia.place.length && event.routePointId ? <JournalPlaceMedia pointId={event.routePointId} first={firstPlaceMedia.get(event.routePointId) === event.id} ids={eventMedia.place} renderMedia={ids => <JournalMedia assets={visual.filter(m => ids.includes(m.id))} />} /> : null}
            {hasJournalReadingSuggestion(event, suggestion) && suggestion ? <details><summary tabIndex={0}>AI 阅读建议</summary><p className="daily-journal__prose">{suggestion.text}</p>{suggestion.background ? <p>背景补充（未经检索核实，不属于亲历记录）：{suggestion.background}</p> : null}
              {draft && suggestion.text.trim() && suggestion.text.trim() !== event.text.trim() ? <button disabled={!!busy || event.edited} onClick={() => updateEvent(c.id, event.id, { text: suggestion.text })}>{event.edited ? "正文已编辑，请手动合并建议" : "核对后采用这条正文"}</button> : null}
            </details> : null}
          </section>;
        })}
      </article>)}
      </> : draft ? <JournalReadingView chapters={draft.chapters} journey={journey} renderMedia={ids => <JournalMedia assets={visual.filter(media => ids.includes(media.id))} />} /> : null}
    </> : null}
  </div>;
}
