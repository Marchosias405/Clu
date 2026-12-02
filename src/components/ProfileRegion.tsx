import type { PropsWithChildren } from 'react';

export type ProfileRegionProps = PropsWithChildren<{
  area: 'overview' | 'account' | 'intro' | 'basics' | 'interests' | 'social' | 'student' | 'details';
}>;

export default function ProfileRegion({ children }: ProfileRegionProps) {
  return <>{children}</>;
}
