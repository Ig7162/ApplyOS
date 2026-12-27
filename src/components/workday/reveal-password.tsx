"use client";

import { useEffect, useState, type FormEvent } from "react";
import { revealWorkdayPasswordAction } from "@/app/profile/workday-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";

const HIDE_AFTER_MS = 60_000;

/** The password lives only in this component's state, and only for a minute. */
export function RevealPassword({ accountId, label, firstTime = false }: { accountId: string; label: string; firstTime?: boolean }) {
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (shown === null) return;
    const t = setTimeout(() => setShown(null), HIDE_AFTER_MS);
    return () => clearTimeout(t);
  }, [shown]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      const res = await revealWorkdayPasswordAction(accountId, mine);
      if (res.ok) {
        setShown(res.password);
        setOpen(false);
        setCopied(false);
      } else setNote(res.error);
    } catch {
      setNote("Couldn't reach ApplyOS. Try again.");
    } finally {
      setMine("");
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(shown ?? "");
      setCopied(true);
    } catch {
      setNote("Copy failed: select the password and copy it yourself.");
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {firstTime ? <p className="text-sm font-semibold">Save this password in your password manager.</p> : null}
      {shown !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <code className="select-all break-all rounded-[10px] bg-soft px-3 py-2 text-sm">{shown}</code>
          <Button onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
          <Button variant="ghost" onClick={() => setShown(null)}>Hide</Button>
        </div>
      ) : open ? (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm">
            Your ApplyOS password
            <input type="password" autoComplete="current-password" required maxLength={128} value={mine} onChange={(e) => setMine(e.target.value)} className={fieldClass} />
          </label>
          <Button type="submit" variant="primary" disabled={busy}>Show</Button>
          <Button variant="ghost" onClick={() => { setOpen(false); setMine(""); setNote(null); }}>Cancel</Button>
        </form>
      ) : (
        <Button className="self-start" onClick={() => setOpen(true)}>{label}</Button>
      )}
      {note ? <p role="alert" className="text-sm text-danger-ink">{note}</p> : null}
    </div>
  );
}
