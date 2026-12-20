import { connectActivitySignals } from './activitySignals';
import type { ConnectMessages } from './messagesRealtime';

export function connectAccountMessages(userId: string, accessToken: string): ConnectMessages {
  return connectActivitySignals('messages', userId, accessToken);
}
