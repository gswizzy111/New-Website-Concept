"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AdminInvite, AdminLogin } from "@/lib/admin-invites";
import { INVITE_DAYS } from "@/lib/admin-invite-rules";

const FIELD_CN = "w-full h-10 border border-border rounded-lg px-3 text-sm focus:outline-none focus:border-primary transition-colors bg-white";
const LABEL_CN = "block text-xs font-semibold text-muted-foreground mb-1.5";
const BUTTON_CN = "self-start h-10 px-5 bg-primary text-white text-sm font-bold rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50";
const PANEL_CN = "bg-white rounded-xl border border-border overflow-hidden mb-6";
const PILL_CN = "text-[10px] font-bold px-2 py-0.5 rounded-full";

function when(iso: string | null) {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

async function send(method: string, url: string, body: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = res ? await res.json().catch(() => ({})) : {};
  return { ok: !!res?.ok, data: data as Record<string, unknown> };
}

type Created = { link: string; email: string | null; emailed: boolean | null; expiresAt: string };

/** An action waiting for the admin's current password. `run` answers an error to show, or null when done. */
type Pending = { title: string; detail: string; confirmLabel: string; danger?: boolean; run: (password: string) => Promise<string | null> };

/** The small confirm step: the admin's current password before an invite or a switch. */
function ConfirmStep({ pending, onClose }: { pending: Pending; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return setError("Enter your current password.");
    setBusy(true);
    setError("");
    const problem = await pending.run(password);
    setBusy(false);
    if (problem) {
      setError(problem);
      setPassword("");
      input.current?.focus();
      return;
    }
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onSubmit={submit}
        className="w-full max-w-sm bg-white rounded-xl border border-border p-6 shadow-lg flex flex-col gap-3"
      >
        <h2 id="confirm-title" className="font-heading font-black text-base text-foreground">{pending.title}</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">{pending.detail}</p>
        <div>
          <label htmlFor="confirm-password" className={LABEL_CN}>Your current password</label>
          <input
            id="confirm-password"
            ref={input}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={FIELD_CN}
          />
        </div>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-2 justify-end mt-1">
          <button type="button" onClick={onClose} disabled={busy} className="h-10 px-4 rounded-lg border border-border text-sm font-bold text-foreground hover:bg-secondary disabled:opacity-50">
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className={`h-10 px-4 rounded-lg text-white text-sm font-bold disabled:opacity-50 ${pending.danger ? "bg-red-600 hover:bg-red-700" : "bg-primary hover:bg-primary/90"}`}
          >
            {busy ? "Checking…" : pending.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

export function AdminsManager({ admins, invites, meId, meIsOwner }: { admins: AdminLogin[]; invites: AdminInvite[]; meId: string; meIsOwner: boolean }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [email, setEmail] = useState("");
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const closePending = useCallback(() => setPending(null), []);

  const activeCount = admins.filter((a) => a.active).length;
  const open = invites.filter((i) => i.state === "open");
  const used = invites.filter((i) => i.state === "used");

  function createInvite(e: React.FormEvent) {
    e.preventDefault();
    const body = { note: note.trim(), email: email.trim() };
    setPending({
      title: "Create an invite link",
      detail: body.email
        ? `Whoever opens the link gets full admin access. It will also be emailed to ${body.email}.`
        : "Whoever opens the link gets full admin access, so only send it to the person you mean.",
      confirmLabel: "Create link",
      run: async (current_password) => {
        const { ok, data } = await send("POST", "/api/admin/admins/invites", { ...body, current_password });
        if (!ok) return String(data.error ?? "Could not create the invite. Please try again.");
        setCreated({ link: String(data.link), email: (data.email as string | null) ?? null, emailed: (data.emailed as boolean | null) ?? null, expiresAt: String(data.expiresAt) });
        setCopied(false);
        setNote("");
        setEmail("");
        router.refresh();
        return null;
      },
    });
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy the invite link:", link);
    }
  }

  function revoke(invite: AdminInvite) {
    setPending({
      title: "Revoke this invite?",
      detail: "The link stops working right away.",
      confirmLabel: "Revoke",
      danger: true,
      run: async (current_password) => {
        const { ok, data } = await send("DELETE", "/api/admin/admins/invites", { id: invite.id, current_password });
        if (!ok) return String(data.error ?? "Could not revoke the invite. Please try again.");
        router.refresh();
        return null;
      },
    });
  }

  function setActive(a: AdminLogin, active: boolean) {
    setPending({
      title: active ? `Switch ${a.username} back on?` : `Switch off ${a.username}?`,
      detail: active
        ? "They can sign in again with their old password."
        : "They'll be signed out right away, and open invites they made stop working.",
      confirmLabel: active ? "Switch on" : "Switch off",
      danger: !active,
      run: async (current_password) => {
        const { ok, data } = await send("PATCH", "/api/admin/admins", { id: a.id, active, current_password });
        if (!ok) return String(data.error ?? "Could not save. Please try again.");
        router.refresh();
        return null;
      },
    });
  }

  return (
    <>
      {pending && <ConfirmStep pending={pending} onClose={closePending} />}

      <div className="bg-white rounded-xl border border-border p-6 mb-6">
        <h2 className="font-heading font-black text-base text-foreground">Invite an admin</h2>
        <p className="text-sm text-muted-foreground mt-1 mb-4">
          Makes a link that works once, for {INVITE_DAYS} days. Whoever opens it gets full admin access, so only send it to the person you mean.
        </p>
        <form onSubmit={createInvite} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="inv-note" className={LABEL_CN}>Note or name (optional)</label>
              <input id="inv-note" className={FIELD_CN} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Sam, weekend help" />
            </div>
            <div>
              <label htmlFor="inv-email" className={LABEL_CN}>Email it to (optional)</label>
              <input id="inv-email" className={FIELD_CN} type="email" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="sam@example.com" />
            </div>
          </div>
          <button type="submit" disabled={!!pending} className={BUTTON_CN}>Invite an admin</button>
        </form>

        {created && (
          <div className="mt-5 rounded-lg border border-green-200 bg-green-50 p-4" role="status">
            <p className="text-sm font-semibold text-green-900 mb-2">
              Invite link ready. It works once and expires {when(created.expiresAt)}.
            </p>
            <div className="flex gap-2">
              <input readOnly value={created.link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} className={`${FIELD_CN} font-mono text-xs`} />
              <button type="button" onClick={() => copy(created.link)} className="shrink-0 h-10 px-4 rounded-lg bg-gray-900 text-white text-sm font-bold hover:bg-gray-800">
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            {created.email && created.emailed && <p className="text-xs text-green-900 mt-2">Also emailed to {created.email}.</p>}
            {created.email && created.emailed === false && (
              <p className="text-xs text-red-700 mt-2">The email to {created.email} didn&apos;t send. Copy the link and send it yourself.</p>
            )}
            <p className="text-xs text-muted-foreground mt-2">This is the only time the link is shown. Lost it? Revoke the invite and make a new one.</p>
          </div>
        )}
      </div>

      <div className={PANEL_CN}>
        <div className="px-5 py-4 border-b border-border">
          <h2 className="font-heading font-black text-base text-foreground">Admin logins</h2>
        </div>
        {admins.map((a) => {
          const me = a.id === meId;
          const lastActive = a.active && activeCount <= 1;
          // Only owners switch logins, never their own, never an owner's (off)
          const canSwitch = meIsOwner && !me && (!a.active || !a.is_owner);
          return (
            <div key={a.id} className="px-5 py-4 border-b border-border last:border-0 flex items-center gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="font-semibold text-sm text-foreground">{a.username}</p>
                  {a.is_owner && <span className={`${PILL_CN} bg-amber-100 text-amber-800`}>Owner</span>}
                  {me && <span className={`${PILL_CN} bg-primary/10 text-primary`}>You</span>}
                  {a.active ? (
                    <span className={`${PILL_CN} bg-green-100 text-green-700`}>Active</span>
                  ) : (
                    <span className={`${PILL_CN} bg-gray-200 text-gray-700`}>Switched off</span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground truncate">{a.email ?? "No recovery email"}</p>
                <p className="text-xs text-muted-foreground">Last sign-in: {when(a.last_login_at)}</p>
              </div>
              {canSwitch && (
                a.active ? (
                  <button
                    onClick={() => setActive(a, false)}
                    disabled={!!pending || lastActive}
                    title={lastActive ? "The last active admin can't be switched off." : undefined}
                    className="shrink-0 text-xs font-bold text-red-600 hover:text-red-800 hover:underline disabled:opacity-50 disabled:no-underline"
                  >
                    Switch off
                  </button>
                ) : (
                  <button onClick={() => setActive(a, true)} disabled={!!pending} className="shrink-0 text-xs font-bold text-primary hover:underline disabled:opacity-50">
                    Switch back on
                  </button>
                )
              )}
            </div>
          );
        })}
      </div>

      <div className={PANEL_CN}>
        <div className="px-5 py-4 border-b border-border">
          <h2 className="font-heading font-black text-base text-foreground">Open invites</h2>
        </div>
        {open.length === 0 && <div className="px-5 py-8 text-center text-sm text-muted-foreground">No open invites.</div>}
        {open.map((i) => (
          <div key={i.id} className="px-5 py-4 border-b border-border last:border-0 flex items-center gap-4">
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-sm text-foreground [overflow-wrap:anywhere]">{i.note || i.email || "Invite"}</p>
              {i.note && i.email && <p className="text-xs text-muted-foreground truncate">{i.email}</p>}
              <p className="text-xs text-muted-foreground">Made by {i.created_by ?? "a removed admin"} · expires {when(i.expires_at)}</p>
            </div>
            <button onClick={() => revoke(i)} disabled={!!pending} className="shrink-0 text-xs font-bold text-red-600 hover:text-red-800 hover:underline disabled:opacity-50">
              Revoke
            </button>
          </div>
        ))}
      </div>

      <div className={PANEL_CN}>
        <div className="px-5 py-4 border-b border-border">
          <h2 className="font-heading font-black text-base text-foreground">Used invites</h2>
        </div>
        {used.length === 0 && <div className="px-5 py-8 text-center text-sm text-muted-foreground">None yet.</div>}
        {used.map((i) => (
          <div key={i.id} className="px-5 py-4 border-b border-border last:border-0">
            <p className="text-sm text-foreground [overflow-wrap:anywhere]">
              {i.note || i.email || "Invite"} <span className="text-muted-foreground">became</span> <span className="font-semibold">{i.used_username}</span>
            </p>
            <p className="text-xs text-muted-foreground">Made by {i.created_by ?? "a removed admin"} · used {when(i.used_at)}</p>
          </div>
        ))}
      </div>
    </>
  );
}
