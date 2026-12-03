import type { PreferencesSectionProps } from './NotificationLayout';
import './notification-pages.css';

export { View as NotificationPage } from 'react-native';

export function PreferencesSection({ area, children }: PreferencesSectionProps) {
  return <div className={`clu-push-section clu-push-${area}`}>{children}</div>;
}
