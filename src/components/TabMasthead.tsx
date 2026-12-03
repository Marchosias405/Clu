import type { PropsWithChildren } from 'react';
export { BottomTabBar as DesktopTabBar } from '@react-navigation/bottom-tabs';

export type MainTab = 'index' | 'courses' | 'requests' | 'messages' | 'profile';

export function TabHeaderSlot({ children }: PropsWithChildren<{ tab: MainTab }>) {
  return <>{children}</>;
}
