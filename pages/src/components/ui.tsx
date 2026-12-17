import type { ReactNode } from "react";

export function Card({ title, extra, children }: { title?: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
      {title ? (
        <header className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-base font-semibold">{title}</h2>
          {extra}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="rounded-xl bg-bg px-3 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">
        {value}
        {unit ? <span className="ml-1 text-sm font-normal text-muted">{unit}</span> : null}
      </p>
    </div>
  );
}

export function Loading() {
  return <p role="status" className="text-sm text-muted">加载中…</p>;
}

export function Notice({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

export function Empty({ children }: { children: string }) {
  return <p className="text-sm text-muted">{children}</p>;
}
