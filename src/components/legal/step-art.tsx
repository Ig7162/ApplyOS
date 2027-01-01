import type { ReactNode } from "react";

export type StepArtName = "add" | "fill" | "ask" | "submit";

/** A browser window with its dots, drawn with the design tokens so it follows light and dark. */
const Frame = ({ children }: { children: ReactNode }) => (
  <>
    <rect x="1" y="1" width="158" height="88" rx="8" className="fill-inset stroke-line-strong" />
    <path d="M1 18h158" className="stroke-line-strong" />
    <circle cx="11" cy="10" r="2.5" className="fill-control-off" />
    <circle cx="19" cy="10" r="2.5" className="fill-control-off" />
    {children}
  </>
);

const box = "fill-card stroke-line-strong";

const ART: Record<StepArtName, ReactNode> = {
  // A job link pasted into a box, with a button.
  add: (
    <>
      <rect x="14" y="40" width="98" height="22" rx="6" className={box} />
      <path d="M24 51h62" strokeWidth="4" strokeLinecap="round" className="stroke-control-off" />
      <rect x="118" y="40" width="28" height="22" rx="6" className="fill-primary" />
      <path d="M132 45v12M126 51h12" strokeWidth="2.5" strokeLinecap="round" className="stroke-on-primary" />
    </>
  ),
  // Form fields with answers going in.
  fill: (
    <>
      {[26, 46, 66].map((y, i) => (
        <g key={y}>
          <rect x="14" y={y} width="132" height="15" rx="4" className={box} />
          <path d={`M22 ${y + 7.5}h${[70, 96, 40][i]}`} strokeWidth="4" strokeLinecap="round" className="stroke-success-solid" />
        </g>
      ))}
    </>
  ),
  // One field it could not fill, marked for you.
  ask: (
    <>
      <rect x="14" y="28" width="132" height="15" rx="4" className={box} />
      <path d="M22 35.5h70" strokeWidth="4" strokeLinecap="round" className="stroke-control-off" />
      <rect x="14" y="54" width="132" height="22" rx="4" className="fill-warn stroke-warn-solid" />
      <circle cx="27" cy="65" r="7" className="fill-warn-solid" />
      <path d="M27 61v5M27 69h.01" strokeWidth="2.5" strokeLinecap="round" className="stroke-card" />
      <path d="M42 65h60" strokeWidth="4" strokeLinecap="round" className="stroke-warn-solid" />
    </>
  ),
  // A checked list and the Submit button.
  submit: (
    <>
      {[30, 44].map((y) => (
        <g key={y}>
          <path d={`M18 ${y}l4 4 7-8`} fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="stroke-success-solid" />
          <path d={`M38 ${y}h84`} strokeWidth="4" strokeLinecap="round" className="stroke-control-off" />
        </g>
      ))}
      <rect x="46" y="58" width="68" height="22" rx="6" className="fill-primary" />
      <text x="80" y="73" textAnchor="middle" fontSize="11" fontWeight="600" className="fill-on-primary">Submit</text>
    </>
  ),
};

/** Decoration only: the step's title and text say the same. */
export function StepArt({ name }: { name: StepArtName }) {
  return (
    <svg aria-hidden viewBox="0 0 160 90" className="w-full max-w-64 self-center">
      <Frame>{ART[name]}</Frame>
    </svg>
  );
}
