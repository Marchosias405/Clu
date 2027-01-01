import type { PropsWithChildren } from "react";

export type RequestLayoutProps = PropsWithChildren<{
  area: "filters" | "results" | "summary" | "actions" | "offer-cards";
}>;

export default function RequestLayout({ children }: RequestLayoutProps) {
  return <>{children}</>;
}
