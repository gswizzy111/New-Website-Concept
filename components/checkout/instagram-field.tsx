"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { INSTAGRAM_FIELD_NOTE, instagramHandleOk } from "@/lib/instagram/handle";
import { FieldNote } from "@/components/checkout/field-note";

/**
 * The optional Instagram username at checkout (restoration and PSA prep),
 * shown only while Instagram updates are set up (lib/instagram/config.ts).
 * It recommends itself: the note says what it's for. Never blocks checkout:
 * a username that can't be one gets a note here and is left off the order.
 */
export function InstagramField({
  id,
  value,
  onChange,
  inputClassName,
  labelClassName,
  className,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  inputClassName: string;
  labelClassName?: string;
  className?: string;
}) {
  const [left, setLeft] = useState(false);
  const problem = left && !instagramHandleOk(value) ? "That doesn't look like an Instagram username." : null;
  const noteId = `${id}-note`;
  const problemId = `${id}-problem`;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className={cn("flex flex-wrap items-center gap-2", labelClassName)}>
        Instagram
        <span className="text-xs font-normal text-muted-foreground">(optional)</span>
        <span className="rounded-full bg-sun px-2 py-0.5 text-[11px] font-bold uppercase tracking-[0.06em] text-ink">Recommended</span>
      </label>
      <div className="relative">
        <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-[15px] font-semibold text-ink-soft">@</span>
        <input
          id={id}
          className={cn(inputClassName, "pl-8")}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={(e) => {
            const v = e.target.value.trim().replace(/^@+/, "");
            if (v !== value) onChange(v);
            if (v) setLeft(true);
          }}
          placeholder="yourusername"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          maxLength={100}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${problemId} ${noteId}` : noteId}
        />
      </div>
      <FieldNote id={problemId} text={problem} />
      <p id={noteId} className="text-[13px] leading-snug text-ink-soft">{INSTAGRAM_FIELD_NOTE}</p>
    </div>
  );
}
