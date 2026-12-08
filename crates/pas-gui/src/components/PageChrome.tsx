import type { ReactNode } from "react";
import "./pageChrome.css";

interface PageHeaderProps {
  title: string;
  summary?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({ title, summary, actions, className }: PageHeaderProps) {
  return (
    <header className={`pas-page-head${className ? ` ${className}` : ""}`}>
      <div className="pas-page-head-title">
        <h1>{title}</h1>
        {summary && <span>{summary}</span>}
      </div>
      {actions && <div className="pas-page-head-actions">{actions}</div>}
    </header>
  );
}

export function SettingsHeader({ title, summary }: { title: string; summary?: ReactNode }) {
  return (
    <header className="pas-settings-head">
      <h2>{title}</h2>
      {summary && <p>{summary}</p>}
    </header>
  );
}

export function PasEmpty({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="pas-empty" role="status">
      <span className="pas-empty-icon" aria-hidden="true">{icon}</span>
      <p>{children}</p>
      {action}
    </div>
  );
}
