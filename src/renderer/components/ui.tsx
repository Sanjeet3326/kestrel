// Small shared UI pieces.
import { useEffect, useRef, type ReactNode } from 'react';
import { render } from '@shared/markdown';
import { renderMermaid } from '../lib/mermaid';

export function Markdown({ text, done = true, className = 'body' }: { text: string; done?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (done) void renderMermaid(ref.current); }, [text, done]);
  return <div ref={ref} className={className + (done ? '' : ' cursor')} dangerouslySetInnerHTML={{ __html: render(text) }} />;
}

export const Spinner = () => <span className="spinner" />;

export function Notice({ children }: { children: ReactNode }) { return <div className="notice">{children}</div>; }

export function Meter({ value, threshold, voiced, big }: { value: number; threshold?: number; voiced?: boolean; big?: boolean }) {
  return (
    <span className={'meter' + (big ? ' big' : '')}>
      <i style={{ width: `${Math.round(value * 100)}%`, background: voiced === undefined ? undefined : voiced ? 'var(--good)' : 'var(--muted)' }} />
      {threshold !== undefined && <b className="thr" style={{ left: `${Math.min(100, threshold * 1200)}%` }} />}
    </span>
  );
}

export function Select({ value, onChange, options, id }: { value: string; onChange(v: string): void; options: [string, string][]; id?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

/** Field with a visible label (the app's form style). */
export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return <label>{label}{hint && <> <span className="muted">{hint}</span></>}{children}</label>;
}

export function ConnectionLine({ ok, label, model, error }: { ok: boolean; label?: string; model?: string; error?: string }) {
  return ok ? <span><b>{label}</b> · {model}</span> : <span style={{ color: 'var(--bad)' }}>{error}</span>;
}
