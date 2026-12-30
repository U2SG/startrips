import { useRef, useState } from "react";
import { commandBarExpiryLabel, type CommandSurface } from "./commandBarModel";
import type { CommandIntent } from "./journeyApi";
import type { ProposalCardModel } from "./ProposalCard";

export type CommandSession = {
  sessionId: string;
  text: string;
  surface: CommandSurface;
  offered: CommandIntent[];
  intent: CommandIntent | "unsupported" | null;
  outcome: "proposal" | "note" | "failed" | "stopped";
  summary: string;
  model: string | null;
  errorCode: string | null;
  elapsedMs: number;
};

// Project only the initial proposal. Never read the DOM, created link, media URLs or API exceptions.
export function commandSummary(card: ProposalCardModel, journeys: readonly { id: string; title: string }[]) {
  const title = (id: string) => journeys.find(journey => journey.id === id)?.title ?? "未匹配";
  const unmatched = "unmatched" in card && card.unmatched ? ` · ${card.unmatched}` : "";
  switch (card.kind) {
    case "note": return card.text;
    case "create-journey": return "记录一段新旅程";
    case "globe-focus": return "只看地球";
    case "navigate": return `打开「${title(card.journeyId)}」${unmatched}`;
    case "share": return `${card.filter ? "只分享风景照" : "分享"} · ${commandBarExpiryLabel(card.expiry)} · ${card.journeyIds.map(title).join("、")}${unmatched}`;
    case "route-order": return card.rows.map(row => `${row.label} (${row.from}→${row.to})`).join("、") + unmatched;
    case "assign-photos": return `${card.selectionCount} 张照片 · ${card.targets.map(target => target.label).join("、")}${unmatched}`;
  }
}

export function feedbackText(value: string, limit: number) {
  return value.replace(/https?:\/\/[^\s]+/gi, "[链接]").replaceAll("\0", "").trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") || "（空）";
}

export function CommandFeedback({ session }: { session: CommandSession }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const submitted = useRef(false);
  async function send() {
    if (submitted.current) return;
    submitted.current = true;
    setState("sending");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch("/api/intents/feedback", {
        credentials: "include", method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(session), signal: controller.signal,
      });
      if (!response.ok || (await response.json()).sessionId !== session.sessionId) throw new Error();
      setState("sent");
    } catch {
      submitted.current = false;
      setState("failed");
    } finally {
      clearTimeout(timer);
    }
  }
  return <div className="command-bar__feedback">
    {state === "sent" ? <span role="status">反馈已提交 · {session.sessionId.slice(0, 8)}</span> : <>
      {state === "failed" ? <span role="alert">未确认收到反馈，可重试。</span> :
        <span role="status">{state === "sending" ? "正在提交反馈…" : "仅提交本次提问、结果摘要和诊断信息"}</span>}
      <button type="button" disabled={state === "sending"} onClick={() => void send()}>
        {state === "failed" ? "重试反馈" : "反馈这次问题"}
      </button>
    </>}
  </div>;
}
