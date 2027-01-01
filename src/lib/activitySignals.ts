import { RealtimeClient } from '@supabase/supabase-js';
import { env } from './env';
import type { ConnectMessages } from './messagesRealtime';

type Stream = 'messages' | 'notifications';

// Postgres Changes checks SELECT policies when distributing each row. The
// subscription stays the same when a factor changes on this or another device,
// including when Auth still has the previous token after a failed refresh.
export function connectActivitySignals(stream: Stream, userId: string, accessToken: string): ConnectMessages {
  return callbacks => {
    if (accessToken.startsWith('demo.')) {
      callbacks.ready();
      return () => {};
    }
    // A dedicated client per login keeps delayed cleanup away from its successor.
    const client = new RealtimeClient(`${env.supabaseUrl.replace(/^http/, 'ws')}/realtime/v1`, {
      params: { apikey: env.supabasePublishableKey },
      accessToken: async () => accessToken,
    });
    let closed = false;
    const filter = { schema: 'public', table: 'activity_signals', filter: `recipient_id=eq.${userId}` };
    const signal = (event: { new: Record<string, unknown> }) => {
      // Only invalidate. All account data comes from the authorized RPCs.
      if (!closed && event.new?.recipient_id === userId && event.new.stream === stream) callbacks.changed(null);
    };
    // The Postgres subscription captures the claims sent with the initial join.
    // Waiting for Auth here avoids a successful but anonymous subscription.
    void client.setAuth(accessToken).then(() => {
      if (closed) return;
      const channel = client.channel(`clu:activity:${stream}`);
      channel.on('postgres_changes', { ...filter, event: 'INSERT' }, signal)
        .on('postgres_changes', { ...filter, event: 'UPDATE' }, signal)
        .subscribe(status => {
          if (closed) return;
          if (status === 'SUBSCRIBED') callbacks.ready();
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') callbacks.unavailable();
        });
    }).catch(() => { if (!closed) callbacks.unavailable(); });
    return () => {
      closed = true;
      void client.disconnect();
      void client.removeAllChannels().catch(() => { /* Already disconnected. */ });
    };
  };
}
