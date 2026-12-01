import type { PropsWithChildren } from 'react';

export type ModerationRegionProps = PropsWithChildren<{
  area: 'context' | 'records' | 'panel' | 'stack' | 'toolbar';
}>;

export default function ModerationRegion({ children }: ModerationRegionProps) {
  return <>{children}</>;
}
