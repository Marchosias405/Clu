import type { RequestLayoutProps } from "./RequestLayout";
import "./request-pages.css";

export default function RequestLayout({ area, children }: RequestLayoutProps) {
  return <div className={`clu-request-region clu-request-${area}`}>{children}</div>;
}
