import type { PropsWithChildren } from "react";
import CampusScene from "./CampusScene.web";
import "./auth-panel.css";

export function AuthPanel({ children }: PropsWithChildren) {
  return <>
    <CampusScene />
    <main className="clu-auth-panel">{children}</main>
  </>;
}

export function AuthBrand({ children }: PropsWithChildren) {
  return <div className="clu-auth-brand">{children}</div>;
}
