"use client";

import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { KeywordPanel as Panel, UsableKeyword } from "@/domain/keyword-panel";

const chip = "rounded-full px-2.5 py-1 text-xs font-medium";

function Usable({ item, labels, busy, onRewrite, onAddSkill }: {
  item: UsableKeyword;
  labels: Record<string, string>;
  busy: boolean;
  onRewrite(at: string, keyword: string): void;
  onAddSkill(keyword: string): void;
}) {
  const bullets = item.bullets.filter((at) => labels[at] !== undefined);
  const [at, setAt] = useState("");
  const chosen = bullets.includes(at) ? at : (bullets[0] ?? "");
  return (
    <li className="flex flex-col gap-2 rounded-[10px] border border-line p-3">
      <p className="text-sm font-semibold">{item.keyword}</p>
      {bullets.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          <select value={chosen} onChange={(e) => setAt(e.target.value)} aria-label={`Bullet to mention ${item.keyword} in`} className={`${fieldClass} min-w-0 flex-1 basis-48`}>
            {bullets.map((key) => (
              <option key={key} value={key}>
                {labels[key]}
              </option>
            ))}
          </select>
          <button type="button" className={buttonClass("secondary")} disabled={busy} onClick={() => {
              onRewrite(chosen, item.keyword);
              // The suggestion, with its "Apply it", appears under that bullet.
              document.getElementById(`bullet-${chosen}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}>
            Use in a bullet
          </button>
        </div>
      ) : (
        <p className="text-xs text-muted">No bullet of yours shows it, so it is not put into one.</p>
      )}
      <button type="button" className={buttonClass("ghost", "self-start")} disabled={busy} onClick={() => onAddSkill(item.keyword)}>
        Apply it: add to Skills
      </button>
    </li>
  );
}

export function KeywordPanel({ panel, labels, busy, onRewrite, onAddSkill }: {
  panel: Panel;
  /** `<entryId>:<source>` to a short name of that bullet. */
  labels: Record<string, string>;
  busy: boolean;
  onRewrite(at: string, keyword: string): void;
  onAddSkill(keyword: string): void;
}) {
  if (panel.used.length + panel.usable.length + panel.missing.length === 0) {
    return <p className="text-sm text-muted">No technical keywords were found in the job description.</p>;
  }
  return (
    <section aria-label="Job keywords" className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">Job keywords</h3>
      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-semibold text-muted">On your resume ({panel.used.length})</h4>
        <ul className="flex flex-wrap gap-1.5">
          {panel.used.map((k) => (
            <li key={k} className={`${chip} bg-teal-badge text-teal-badge-ink`}>{k}</li>
          ))}
          {panel.used.length === 0 ? <li className="text-xs text-muted">None yet.</li> : null}
        </ul>
      </div>
      {panel.usable.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h4 className="text-xs font-semibold text-muted">In your data, not on the resume ({panel.usable.length})</h4>
          <ul className="grid gap-2 md:grid-cols-2">
            {panel.usable.map((item) => (
              <Usable key={item.keyword} item={item} labels={labels} busy={busy} onRewrite={onRewrite} onAddSkill={onAddSkill} />
            ))}
          </ul>
        </div>
      ) : null}
      {panel.missing.length > 0 ? (
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-semibold text-muted">Gaps: asked for, not in your data ({panel.missing.length})</h4>
          <ul className="flex flex-wrap gap-1.5">
            {panel.missing.map((k) => (
              <li key={k} className={`${chip} bg-neutral-badge text-neutral-badge-ink`}>{k}</li>
            ))}
          </ul>
          <p className="text-xs text-muted">These are never added. If you do have one, add it to your profile and write a new draft.</p>
        </div>
      ) : null}
    </section>
  );
}
