"use client";
import { cn } from "@/lib/utils";

export const VOCAL_EVENTS_EN = ["(laugh)", "(sigh)", "(cough)", "(clears throat)", "(breath)", "(chuckle)"];
export const VOCAL_EVENTS_ZH = ["[笑]", "[叹气]", "[咳嗽]", "[清嗓子]"];

/** Insert text at the textarea caret and return the new value. */
export function insertAtCaret(el: HTMLTextAreaElement | null, value: string, snippet: string) {
  if (!el) return value + (value.endsWith(" ") || !value ? "" : " ") + snippet + " ";
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? value.length;
  const before = value.slice(0, start);
  const pad = before && !before.endsWith(" ") ? " " : "";
  const next = before + pad + snippet + " " + value.slice(end);
  const caret = (before + pad + snippet + " ").length;
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(caret, caret);
  });
  return next;
}

export function VocalEventChips({ onInsert, className, zh }: { onInsert: (tag: string) => void; className?: string; zh?: boolean }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {(zh ? VOCAL_EVENTS_ZH : VOCAL_EVENTS_EN).map((tag) => (
        <button
          key={tag}
          type="button"
          onClick={() => onInsert(tag)}
          className="rounded-full border border-border bg-background px-2.5 py-1 font-mono text-[11px] text-muted-foreground transition hover:border-brand/40 hover:bg-brand-soft/50 hover:text-foreground"
        >
          {tag}
        </button>
      ))}
    </div>
  );
}
