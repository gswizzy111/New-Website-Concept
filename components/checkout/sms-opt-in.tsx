"use client";

import { SMS_ORDER_NOTICE_TEXT } from "@/lib/sms/consent-text";
import { consentTextParts } from "@/lib/sms-checkout";
import { cn } from "@/lib/utils";

/**
 * Text-message wording, word for word (lib/sms/consent-text.ts), with "SMS
 * Terms" and "Privacy Policy" as links. They open a new tab, so the form
 * keeps what's been typed; a link inside a checkbox's label doesn't tick it.
 * The first sentence takes `leadClassName` (stronger by default, as in the
 * waitlist's opt-in box).
 */
export function SmsConsentWords({ text, leadClassName = "font-semibold text-ink" }: { text: string; leadClassName?: string }) {
  return (
    <>
      {consentTextParts(text).map((part, i) =>
        part.href ? (
          <a
            key={i}
            href={part.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-cobalt-deep underline underline-offset-2 hover:decoration-2"
          >
            {part.text}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : part.lead && leadClassName ? (
          <span key={i} className={leadClassName}>{part.text}</span>
        ) : (
          <span key={i}>{part.text}</span>
        )
      )}
    </>
  );
}

/**
 * Order updates by text are automatic (the owner's call, Nov 28 2026): the
 * restoration and PSA prep checkouts say so in a small note right under the
 * Phone field, in the forms' helper-text style. No box, nothing extra sent:
 * a customer who doesn't want them replies STOP. Give the note an `id` and
 * point the phone input's aria-describedby at it.
 */
export function SmsOrderNotice({ id, className }: { id?: string; className?: string }) {
  return (
    <p id={id} className={cn("text-[13px] leading-snug text-ink-soft", className)}>
      <SmsConsentWords text={SMS_ORDER_NOTICE_TEXT} leadClassName="" />
    </p>
  );
}
