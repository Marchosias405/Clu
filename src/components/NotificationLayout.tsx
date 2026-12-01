import type { PropsWithChildren } from 'react';

export { View as NotificationPage } from 'react-native';

export type PreferencesSectionProps = PropsWithChildren<{ area: 'intro' | 'settings' }>;

export function PreferencesSection({ children }: PreferencesSectionProps) {
  return <>{children}</>;
}
