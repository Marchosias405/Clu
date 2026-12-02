import type { PropsWithChildren } from "react";
import "./home.css";

export default function HomeContent({ children }: PropsWithChildren) {
  return <main className="clu-home-content">{children}</main>;
}
