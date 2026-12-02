import type { ModerationRegionProps } from './ModerationRegion';
import './moderation-pages.css';

export default function ModerationRegion({ area, children }: ModerationRegionProps) {
  return <div className={`clu-mod-region clu-mod-${area}`}>{children}</div>;
}
