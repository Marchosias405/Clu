import type { ProfileRegionProps } from './ProfileRegion';
import './profile-pages.css';

export default function ProfileRegion({ area, children }: ProfileRegionProps) {
  return <div className={`clu-profile-region clu-profile-${area}`}>{children}</div>;
}
