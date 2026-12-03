import { useSyncExternalStore } from 'react';
import type { ConversationWorkspaceProps } from './MessagingLayout';
import './messaging.css';

export { View as MessagingPage } from 'react-native';

const desktop = '(min-width: 56rem)';

function subscribe(onChange: () => void) {
  const query = window.matchMedia(desktop);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function ConversationWorkspace({ inbox, children }: ConversationWorkspaceProps) {
  // Mount the second inbox only while visible, so phones keep one active message screen.
  const wide = useSyncExternalStore(subscribe, () => window.matchMedia(desktop).matches, () => false);
  return <div className="clu-conversation-workspace">
    {wide && <aside aria-label="Conversation inbox">{inbox}</aside>}
    {children}
  </div>;
}
