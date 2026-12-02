"use client";

import { useState } from "react";
import { ADMIN_BUTTON_CN, ADMIN_INPUT_CN } from "../../auth-shell";
import { INVITE_INVALID, INVITE_PASSWORD_MIN, USERNAME_MAX, normalizeUsername, usernameProblem } from "@/lib/admin-invite-rules";

const LABEL_CN = "block text-xs font-semibold text-muted-foreground mb-1.5";

/** The invite page's form. The token goes in the request body, never the address. */
export function InviteForm({ token, email: invitedEmail }: { token: string; email: string | null }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [email, setEmail] = useState(invitedEmail ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dead, setDead] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const problem = usernameProblem(normalizeUsername(username));
    if (problem) return setError(problem);
    if (password.length < INVITE_PASSWORD_MIN) return setError(`Use at least ${INVITE_PASSWORD_MIN} characters for your password.`);
    if (password !== confirm) return setError("The two passwords don't match.");
    setSaving(true);
    const res = await fetch("/api/admin/invite/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, username, password, confirm, email: email.trim() }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok) {
      // A full load, so the admin menu appears with the new session
      window.location.href = "/admin";
      return;
    }
    setSaving(false);
    if (data.error === INVITE_INVALID) setDead(true);
    setError(data.error ?? "Something went wrong. Please try again.");
  }

  if (dead) return <p role="status" className="text-sm text-foreground leading-relaxed mt-4">{INVITE_INVALID}</p>;

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 mt-4">
      <div>
        <label htmlFor="inv-username" className={LABEL_CN}>Username</label>
        <input
          id="inv-username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={USERNAME_MAX}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={ADMIN_INPUT_CN}
          autoFocus
          required
        />
        <p className="text-xs text-muted-foreground mt-1">3 to 32 letters, numbers, _ - or .</p>
      </div>
      <div>
        <label htmlFor="inv-password" className={LABEL_CN}>Password</label>
        <input
          id="inv-password"
          type="password"
          autoComplete="new-password"
          minLength={INVITE_PASSWORD_MIN}
          placeholder={`At least ${INVITE_PASSWORD_MIN} characters`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={ADMIN_INPUT_CN}
          required
        />
      </div>
      <div>
        <label htmlFor="inv-confirm" className={LABEL_CN}>Password again</label>
        <input
          id="inv-confirm"
          type="password"
          autoComplete="new-password"
          minLength={INVITE_PASSWORD_MIN}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          className={ADMIN_INPUT_CN}
          required
        />
      </div>
      <div>
        <label htmlFor="inv-email" className={LABEL_CN}>Recovery email (optional)</label>
        <input
          id="inv-email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={ADMIN_INPUT_CN}
        />
        <p className="text-xs text-muted-foreground mt-1">Where &ldquo;Forgot password?&rdquo; sends a reset link.</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <button type="submit" disabled={saving} className={ADMIN_BUTTON_CN}>{saving ? "Setting up…" : "Set up my login"}</button>
    </form>
  );
}
