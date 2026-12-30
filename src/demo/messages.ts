import type { ConversationMessage, DirectConversationSummary } from '../types/messaging';
import type { NotificationItem } from '../types/notifications';
import type { DemoHandler, DemoState } from './types';

type Chat = {
  id: string;
  peer: string;
  started: string;
  request: boolean;
  read: number;
  messages: ConversationMessage[];
};

export function createMessages(state: DemoState): DemoHandler {
  const { me, blocked, peers, now, id } = state;
  const chats = new Map<string, Chat>();
  const notices: NotificationItem[] = [];
  const revisions = new Map<string, number>();
  const blockedAt = new Map<string, string>();
  const receipts = new Map<string, { report_id: string; created_at: string }>();
  const settings = { messages: true, offers: true, request_updates: true, push_enabled: false, registered: false };
  const time = (ago = 0) => new Date(now() - ago).toISOString();

  function open(peer: string, request: boolean, started = time()) {
    if (!peers.includes(peer) || blocked.has(peer) || (!request && !state.profiles[peer].is_discoverable)) {
      throw new Error('This student is unavailable.');
    }
    const current = [...chats.values()].find(chat => chat.peer === peer);
    if (current) {
      current.request ||= request;
      return current;
    }
    const chat: Chat = { id: id(), peer, started, request, read: 0, messages: [] };
    chats.set(chat.id, chat);
    return chat;
  }
  state.openChat = peer => open(peer, true).id;
  state.notifyOffer = (request, helper, offer) => {
    notices.unshift({
      id: id(), recipient_id: me, actor_id: helper, event_type: 'offer_created',
      title: 'New offer', body: state.profiles[helper].display_name + ' offered to help with your request.',
      request_id: request, offer_id: offer, conversation_id: null, message_id: null,
      navigation_key: 'request_details', created_at: time(), read_at: null,
    });
  };

  function append(chat: Chat, sender: string, body: string, clientId: string, at: string) {
    const message: ConversationMessage = {
      id: id(), conversation_id: chat.id, sender_id: sender,
      sender_display_name: state.profiles[sender].display_name,
      client_message_id: clientId, body, sequence: String(chat.messages.length + 1), created_at: at,
    };
    chat.messages.push(message);
    if (sender !== me) {
      notices.unshift({
        id: id(), recipient_id: me, actor_id: sender, event_type: 'message_received',
        title: 'New message', body: 'You have a new direct message. Open the conversation to read it.',
        navigation_key: 'conversation', conversation_id: chat.id, message_id: message.id,
        request_id: null, offer_id: null, created_at: at, read_at: null,
      });
    }
    return message;
  }

  const study = open(peers[1], false, time(3600000));
  append(study, me, 'Are you still studying at the library this afternoon?', id(), study.started);
  append(study, study.peer, 'Yes! I booked a room on the third floor for 2 pm.', id(), time(3300000));
  study.read = 2;
  notices[0].read_at = time(3000000);
  const delivery = open(peers[0], true, time(600000));
  append(delivery, delivery.peer, 'The print shop has the poster ready. Could you bring it to the club table in the Student Union Building?', id(), delivery.started);

  function summary(chat: Chat): DirectConversationSummary {
    const last = chat.messages.at(-1);
    const peer = state.profiles[chat.peer];
    const hidden = blocked.has(chat.peer);
    const canOpen = !hidden && peer.is_discoverable === true && state.profiles[me].is_discoverable === true;
    return {
      id: chat.id, type: 'direct', status: 'active', created_at: chat.started,
      last_activity_at: last?.created_at ?? chat.started,
      last_message_at: last?.created_at ?? null, last_message_body: last?.body ?? null,
      last_message_sequence: last?.sequence ?? '0', last_read_sequence: String(chat.read),
      unread_count: chat.messages.slice(chat.read).filter(message => message.sender_id !== me).length,
      other_profile_id: chat.peer, other_display_name: canOpen || last || chat.request ? peer.display_name : null, other_profile_deleted: false,
      interaction_blocked: hidden, blocked_by_me: hidden, is_request_chat: chat.request,
      can_open_peer_profile: canOpen,
    };
  }

  return ({ rpc, name, args, query, method }) => {
    if (!rpc) {
      if (method !== 'GET') return undefined;
      if (name === 'direct_conversation_pairs') {
        for (const chat of chats.values()) {
          const [low, high] = [me, chat.peer].sort();
          if (query.get('user_low_id') === 'eq.' + low && query.get('user_high_id') === 'eq.' + high) {
            return [{ conversation_id: chat.id, user_low_id: low, user_high_id: high }];
          }
        }
        return [];
      }
      if (name === 'messages' && query.get('sender_id') === 'eq.' + me) {
        const chat = chats.get(query.get('conversation_id')?.replace(/^eq\./, '') ?? '');
        const clientId = query.get('client_message_id');
        const sent = chat?.messages.find(message => message.sender_id === me
          && (clientId === null || clientId === 'eq.' + message.client_message_id));
        if (!sent) return [];
        const { conversation_id, sender_id, client_message_id } = sent;
        return [clientId === null ? { conversation_id, sender_id } : { conversation_id, sender_id, client_message_id }];
      }
      return undefined;
    }
    const limit = args.p_limit ?? 20;
    const before = (at: string, key: string, cutoff?: string) =>
      !cutoff || at < cutoff || (at === cutoff && key < args.p_before_id);
    const peer: string = args.p_profile_id;
    switch (name) {
      case 'start_direct_conversation': return open(args.p_other_profile_id, false).id;
      case 'start_leaderboard_conversation': return open(peer, false).id;
      case 'start_request_contact_conversation': return state.openChat(args.p_other_profile_id);
      case 'get_my_unread_message_count':
        return [...chats.values()].reduce((total, chat) => total + summary(chat).unread_count, 0);
      case 'get_my_conversations':
      case 'get_my_conversation_summaries':
        return [...chats.values()].map(summary)
          .filter(row => before(row.last_activity_at, row.id, args.p_before_activity_at))
          .sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at) || b.id.localeCompare(a.id))
          .slice(0, limit);
      case 'get_conversation_summary':
      case 'get_conversation_messages':
      case 'get_message_read_receipts':
      case 'mark_conversation_read':
      case 'send_conversation_message': {
        const chat = chats.get(args.p_conversation_id);
        if (!chat) throw new Error('Unknown demo conversation.');
        const { messages } = chat;
        if (name === 'get_conversation_summary') return summary(chat);
        if (name === 'get_conversation_messages') {
          const end = args.p_before_sequence ? Number(args.p_before_sequence) - 1 : messages.length;
          return messages.slice(Math.max(0, end - limit), end).reverse();
        }
        if (name === 'get_message_read_receipts') {
          return messages.filter(m => m.sender_id === me && args.p_message_ids.includes(m.id)).map(m => {
            const reply = messages.slice(Number(m.sequence)).find(row => row.sender_id !== me);
            return { message_id: m.id, is_read: !!reply, read_at: reply?.created_at ?? null };
          });
        }
        if (name === 'mark_conversation_read') {
          chat.read = Math.max(chat.read, Math.min(messages.length, Number(args.p_through_sequence)));
          for (const notice of notices) {
            if (notice.conversation_id === chat.id && messages.slice(0, chat.read).some(m => m.id === notice.message_id)) {
              notice.read_at ??= time();
            }
          }
          return String(chat.read);
        }
        if (blocked.has(chat.peer)) throw new Error('This conversation is read-only.');
        const existing = messages.find(m => m.sender_id === me && m.client_message_id === args.p_client_message_id);
        if (existing && existing.body !== args.p_body) throw new Error('Message already sent.');
        return existing ?? append(chat, me, args.p_body, args.p_client_message_id, time());
      }
      case 'get_my_notifications_v3':
        return notices.filter(n => before(n.created_at, n.id, args.p_before_created_at)).slice(0, limit);
      case 'get_my_notification_unread_count_v3':
        return notices.filter(n => !n.read_at).length;
      case 'mark_my_notification_read': {
        const notice = notices.find(n => n.id === args.p_notification_id);
        if (!notice) throw new Error('Unknown demo notification.');
        notice.read_at ??= time();
        return notice.id;
      }
      case 'mark_all_my_notifications_read_v3': {
        const unread = notices.filter(n => !n.read_at);
        for (const notice of unread) notice.read_at = time();
        return unread.length;
      }
      case 'get_my_push_settings': return settings;
      case 'set_my_push_preference': {
        const key: string = args.p_name;
        if (key === 'messages' || key === 'offers' || key === 'request_updates' || key === 'push_enabled') {
          settings[key] = args.p_enabled === true;
        }
        return settings;
      }
      case 'get_student_block_state':
      case 'set_student_block': {
        if (!peers.includes(peer)) throw new Error('Unknown demo student.');
        const revision = revisions.get(peer) ?? 0;
        if (name === 'set_student_block' && args.p_blocked !== blocked.has(peer)) {
          if (String(revision) !== args.p_expected_revision) throw new Error('Refresh the block status.');
          if (args.p_blocked) {
            blocked.add(peer);
            blockedAt.set(peer, time());
          } else {
            blocked.delete(peer);
            blockedAt.delete(peer);
          }
          revisions.set(peer, revision + 1);
        }
        return { profile_id: peer, interaction_blocked: blocked.has(peer), blocked_by_me: blocked.has(peer),
          revision: String(revisions.get(peer) ?? 0) };
      }
      case 'get_my_blocked_students': {
        const offset = args.p_offset ?? 0;
        return [...blocked].reverse().slice(offset, offset + limit).map(profile_id => ({
          profile_id, display_name: state.profiles[profile_id].display_name,
          blocked_at: blockedAt.get(profile_id), revision: String(revisions.get(profile_id)),
        }));
      }
      case 'get_safety_report_target':
      case 'submit_safety_report': {
        const { p_target_type: target_type, p_target_id: target_id, p_operation_id: operation } = args;
        const message = target_type === 'message' && [...chats.values()]
          .some(chat => chat.messages.some(m => m.id === target_id && m.sender_id !== me));
        if (!(message || target_type === 'course_review' || target_type === 'request'
          || (target_type === 'student' && peers.includes(target_id)))) throw new Error('Unknown demo report target.');
        if (name === 'get_safety_report_target') {
          return { target_type, target_id, target_label: message ? 'Direct message' : 'Course review' };
        }
        // Only retain a local receipt for retry. No report text goes to a moderator.
        if (!receipts.has(operation)) receipts.set(operation, { report_id: id(), created_at: time() });
        return receipts.get(operation);
      }
      default: return undefined;
    }
  };
}
