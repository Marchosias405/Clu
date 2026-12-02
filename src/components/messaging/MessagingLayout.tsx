import type { PropsWithChildren, ReactNode } from 'react';

export { View as MessagingPage } from 'react-native';

export type ConversationWorkspaceProps = PropsWithChildren<{ inbox: ReactNode }>;

export function ConversationWorkspace({ children }: ConversationWorkspaceProps) {
  return <>{children}</>;
}
