"use client";

import { useId, useRef } from "react";
import { Search, X } from "lucide-react";
import { placeSearchCountText, placeSearchEmptyText } from "@/lib/intake/tracking/card-search";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export const PLACE_SEARCH_PLACEHOLDER = "Search by card name, Card ID, customer or order";

/**
 * The search box over a place's cards (the Cracked pile on the Scan page, a
 * desk on the Desk page): the list narrows as staff type (the caller filters
 * with lib/intake/tracking/card-search.ts), and the line under it says how
 * many match. Esc empties it (and goes no further, so the Scan page keeps a
 * move it is waiting for); Enter calls onEnter (the Scan page picks the only
 * match). Typing here never counts as a scan: the scanner listener skips
 * text boxes.
 */
export function PlaceCardSearch({ value, onChange, onEnter, label, shown, total }: {
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  /** Read out for the box: "Search the cards in CRACKED AND WAITING TO BE WORKED ON". */
  label: string;
  /** Cards that match (all of them while the box is empty). */
  shown: number;
  total: number;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const query = value.trim();
  return (
    <div data-place-search className="flex flex-col gap-1.5">
      <label htmlFor={id} className="sr-only">{label}</label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={input}
          id={id}
          type="search"
          name="place-search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && value) {
              e.preventDefault();
              e.stopPropagation();
              onChange("");
            } else if (e.key === "Enter") {
              e.preventDefault();
              onEnter?.();
            }
          }}
          placeholder={PLACE_SEARCH_PLACEHOLDER}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="search"
          className={`h-12 w-full rounded-2xl border border-border bg-white pl-12 pr-12 text-base font-semibold text-foreground placeholder:font-normal placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none ${focusRing}`}
        />
        {value && (
          <button
            type="button"
            data-place-search-clear
            onClick={() => {
              onChange("");
              input.current?.focus();
            }}
            className={`absolute right-1 top-1/2 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground ${focusRing}`}
          >
            <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">Clear search</span>
          </button>
        )}
      </div>
      <p data-place-search-status aria-live="polite" className={`px-1 text-sm ${query && !shown ? "font-bold text-foreground" : "font-semibold text-muted-foreground"}`}>
        {query ? (shown ? placeSearchCountText(shown, total) : placeSearchEmptyText(query)) : ""}
      </p>
    </div>
  );
}
