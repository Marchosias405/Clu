import { connectActivitySignals } from './activitySignals';
import type { ConnectMessages } from './messagesRealtime';

export function connectAccountNotifications(userId: string, accessToken: string): ConnectMessages {
  return connectActivitySignals('notifications', userId, accessToken);
}
