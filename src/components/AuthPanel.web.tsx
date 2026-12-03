import type { PropsWithChildren } from "react";
import "./auth-panel.css";

export function AuthPanel({ children }: PropsWithChildren) {
  return <main className="clu-auth-panel">{children}</main>;
}

export function AuthBrand({ children }: PropsWithChildren) {
  return <div className="clu-auth-brand">{children}</div>;
}
