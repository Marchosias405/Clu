import { TabRaccoon } from '@/components/TabRaccoon';
import { LoadingSkeleton } from '@/components/LoadingState';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import ScreenHeader from '../../components/ScreenHeader';
import { useAuth } from '../../context/AuthContext';
import { useProfile } from '../../context/ProfileContext';
import { useSfuVerification } from '../../context/SfuVerificationContext';
import { useUnreadMessages } from '../../context/UnreadMessagesContext';
import { createConversationInbox } from '../../lib/conversationInbox';
import { loadGroupInvitationPage } from '../../lib/groupConversations';
import { conversationMatchesSearch, getConversationInboxPresentation } from '../../lib/groupMessagingUi';
import { loadConversationPage } from '../../lib/messages';
import { GROUP_MESSAGING_ENABLED } from '../../lib/messagingFeatures';
import { MessagingPage } from './MessagingLayout';

const COLORS = { primary: '#9B1C31', text: '#2B2525', muted: '#635C5C', border: '#ECE3E3', pink: '#FBECEC' };

type InboxProps = { selectedId?: string };

export default function ConversationInbox({ selectedId }: InboxProps = {}) {
  const { user } = useAuth();
  const { profile } = useProfile();
  const { isVerified } = useSfuVerification();
  return user ? <AccountInbox key={`${user.id}:${profile?.isDiscoverable}:${isVerified}`}
    userId={user.id} verified={isVerified} selectedId={selectedId} /> : null;
}

function AccountInbox({ userId, verified, selectedId }: InboxProps & { userId: string; verified: boolean }) {
  const router = useRouter();
  const { unreadCount, refreshUnread, subscribeMessages } = useUnreadMessages();
  const model = useMemo(() => createConversationInbox(async before => {
    const page = await loadConversationPage(userId, { before });
    void refreshUnread();
    return page;
  }), [userId, refreshUnread]);
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const focused = useRef(false);
  const foreground = useRef(AppState.currentState === 'active');
  const invitationEpoch = useRef(0);
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [invitationCount, setInvitationCount] = useState(0);
  const [invitationCountMore, setInvitationCountMore] = useState(false);
  const previousUnreadCount = useRef(unreadCount);
  useEffect(() => subscribeMessages(() => model.invalidate()), [model, subscribeMessages]);
  const loadInvitationPreview = useCallback(async () => {
    if (!GROUP_MESSAGING_ENABLED || !focused.current || !foreground.current) return;
    const ticket = ++invitationEpoch.current;
    try {
      const page = await loadGroupInvitationPage(userId, { limit: 20 });
      if (!focused.current || !foreground.current || ticket !== invitationEpoch.current) return;
      setInvitationCount(page.items.length);
      setInvitationCountMore(page.hasMore);
    } catch {
      // A failed invitation preview must not hide the confirmed inbox or erase a
      // previously loaded count. The invitations screen provides its own retry.
    }
  }, [userId]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    foreground.current = AppState.currentState === 'active';
    model.setActive(foreground.current);
    void loadInvitationPreview();
    return () => { focused.current = false; ++invitationEpoch.current; model.setActive(false); };
  }, [loadInvitationPreview, model]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      foreground.current = next === 'active';
      model.setActive(focused.current && foreground.current);
      if (focused.current && foreground.current) void loadInvitationPreview();
      else ++invitationEpoch.current;
    });
    return () => subscription.remove();
  }, [loadInvitationPreview, model]);
  useEffect(() => {
    if (previousUnreadCount.current === unreadCount || state.loading) return;
    previousUnreadCount.current = unreadCount;
    // Read-state changes also affect row badges. Keep older loaded rows when
    // reconciling this automatic update; manual refresh still resets the page.
    model.invalidate();
  }, [model, unreadCount, state.loading]);
  const refreshInbox = useCallback(() => {
    void model.refresh();
    void loadInvitationPreview();
  }, [loadInvitationPreview, model]);

  const query = search.trim().toLocaleLowerCase();
  const available = useMemo(() => GROUP_MESSAGING_ENABLED ? state.items
    : state.items.filter(item => item.type === 'direct'), [state.items]);
  const visible = useMemo(() => {
    if (!query && !unreadOnly) return available;
    return available.filter(item => (!unreadOnly || item.unread_count > 0)
      && (!query || conversationMatchesSearch(item, query)));
  }, [available, query, unreadOnly]);
  const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const findClassmates = () => router.push('/(tabs)/courses');
  const openConversation = (id: string) => {
    if (id === selectedId) return;
    if (selectedId) router.setParams({ id });
    else router.push({ pathname: '/messages/[id]', params: { id } });
  };
  const emptyText = available.length ? 'No conversations match this view.' : 'No conversations yet. Message a classmate, contact a request’s poster, or reply to a helper from their offer.';

  return <MessagingPage nativeID={selectedId ? 'clu-mail-sidebar' : 'clu-mail-inbox'} style={styles.screen}>
    {!selectedId && <TabRaccoon scene="messages" />}
    <ScreenHeader tab={selectedId ? undefined : 'messages'} rowID={selectedId ? 'clu-mail-sidebar-header' : 'clu-mail-inbox-header'}>
      <Text style={styles.title}>Messages</Text>
      <View style={styles.headerActions}>
        {GROUP_MESSAGING_ENABLED && <Pressable accessibilityRole="button" accessibilityLabel="Create course group" style={styles.headerButton}
          onPress={() => router.push('/messages/groups/create')}>
          <Ionicons name="people-outline" size={24} color="white" />
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel="Find classmates to message" style={styles.headerButton} onPress={findClassmates}>
          <Ionicons name="create-outline" size={24} color="white" />
          <Text testID="inbox-compose-label" style={styles.desktopLabel}>Find classmates</Text>
        </Pressable>
      </View>
    </ScreenHeader>
    <FlatList
      testID="conversation-list"
      data={visible}
      keyExtractor={item => item.id}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={state.loading && state.loaded} onRefresh={refreshInbox} tintColor={COLORS.primary} />}
      ListHeaderComponent={<>
        <View testID="inbox-tools">
          <View style={styles.search}>
            <Ionicons name="search" size={20} color={COLORS.muted} />
            <TextInput accessibilityLabel="Search loaded conversations" value={search} onChangeText={setSearch} placeholder="Search conversations" placeholderTextColor={COLORS.muted} style={styles.searchInput} autoCorrect={false} returnKeyType="search" />
            {!!search && <Pressable accessibilityRole="button" accessibilityLabel="Clear conversation search" style={styles.clear} onPress={() => setSearch('')}><Ionicons name="close-circle" size={20} color={COLORS.muted} /></Pressable>}
          </View>
          {GROUP_MESSAGING_ENABLED && <View style={styles.groupActions}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Group invitations${invitationCount ? `, ${invitationCount}${invitationCountMore ? ' or more' : ''} pending` : ''}`} style={styles.groupAction}
              onPress={() => router.push('/messages/groups/invitations')}>
              <Ionicons name="mail-unread-outline" size={20} color={COLORS.primary} />
              <Text style={styles.groupActionText}>Invitations{invitationCount ? ` (${invitationCount}${invitationCountMore ? '+' : ''})` : ''}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Open past groups" style={styles.groupAction}
              onPress={() => router.push('/messages/groups/history')}>
              <Ionicons name="archive-outline" size={20} color={COLORS.primary} />
              <Text style={styles.groupActionText}>Past groups</Text>
            </Pressable>
          </View>}
          <View style={styles.filters}>
            {[false, true].map(unread => <Pressable key={String(unread)} accessibilityRole="button" accessibilityState={{ selected: unreadOnly === unread }} onPress={() => setUnreadOnly(unread)} style={[styles.filter, unreadOnly === unread && styles.selected]}>
              <Text style={[styles.filterText, unreadOnly === unread && styles.selectedText]}>{unread ? 'Unread' : 'All'}</Text>
            </Pressable>)}
            <Pressable accessibilityRole="button" accessibilityLabel="Refresh messages" disabled={state.loading} accessibilityState={{ disabled: state.loading, busy: state.loading }} style={[styles.refresh, state.loading && styles.disabled]} onPress={refreshInbox}>
              <Text style={styles.filterText}>{state.loading ? 'Refreshing…' : 'Refresh'}</Text>
            </Pressable>
          </View>
        </View>
        {!!state.error && <View style={styles.notice}>
          <Text accessibilityRole="alert" style={styles.error}>{state.error}</Text>
          {state.loaded && <Text style={styles.muted}>Showing the last loaded conversations.</Text>}
          <Pressable accessibilityRole="button" accessibilityLabel="Retry loading messages" disabled={state.loading}
            accessibilityState={{ disabled: state.loading, busy: state.loading }} style={styles.button} onPress={refreshInbox}><Text style={styles.filterText}>Retry</Text></Pressable>
        </View>}
        {state.loading && !state.loaded && state.items.length === 0 && !state.error && <LoadingSkeleton variant="inbox" label="Loading conversations" rows={4} style={styles.loading} />}
      </>}
      ListEmptyComponent={state.loaded && !state.error ? <View style={styles.notice}>
        <Text style={styles.muted}>{emptyText}</Text>
        {!available.length && <Pressable accessibilityRole="button" style={styles.button} onPress={findClassmates}><Text style={styles.filterText}>Find classmates</Text></Pressable>}
      </View> : null}
      renderItem={({ item }) => {
        const presentation = getConversationInboxPresentation(item, verified);
        const group = item.type === 'group' ? item : null;
        const name = presentation.title;
        const initials = name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
        const unread = item.unread_count > 0;
        // The profile route checks current membership and permissions again on tap.
        const canInspect = presentation.hasProfileAction;
        const avatar = <View style={styles.avatar}>{group
          ? <Ionicons name="people" size={23} color={COLORS.primary} />
          : <Text style={styles.initials}>{initials}</Text>}</View>;
        return <View testID="conversation-row" aria-current={item.id === selectedId ? 'page' : undefined} style={styles.row}>
          {canInspect && <Pressable accessibilityRole="button" accessibilityLabel={`View ${name}'s profile`} onPress={() => {
            if (focused.current && foreground.current && model.getSnapshot().items.includes(item)) {
              router.push({ pathname: '/messages/profile/[id]', params: { id: item.id } });
            }
          }}>{avatar}</Pressable>}
          <Pressable accessibilityRole="button" testID="open-conversation"
            accessibilityLabel={`${name}${unread ? `, ${item.unread_count} unread messages` : ''}`}
            style={styles.openChat} onPress={() => openConversation(item.id)}>
            {!canInspect && avatar}
            <View style={styles.body}>
              <View testID="conversation-row-heading" style={styles.topRow}>
                <Text style={[styles.name, unread && styles.bold]}>{name}</Text>
                <Text style={styles.time}>{date.format(new Date(item.last_activity_at))}</Text>
              </View>
              <Text style={group ? styles.groupMeta : styles.muted}>{presentation.subtitle}</Text>
              <Text style={[styles.preview, unread && styles.bold]} numberOfLines={2}>{presentation.preview}</Text>
            </View>
            {unread && <View style={styles.unread}><Text style={styles.unreadText}>{item.unread_count > 99 ? '99+' : item.unread_count}</Text></View>}
          </Pressable>
        </View>;
      }}
      ListFooterComponent={state.cursor ? <View style={styles.footer}>
        {(!!query || unreadOnly) && <Text style={styles.muted}>Load more to include older conversations in this view.</Text>}
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: state.loading }} disabled={state.loading} style={[styles.button, state.loading && styles.disabled]} onPress={() => { void model.refresh(true); }}><Text style={styles.filterText}>{state.loading ? 'Loading…' : 'Load more conversations'}</Text></Pressable>
      </View> : null}
    />
  </MessagingPage>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'white' }, title: { flex: 1, minWidth: 0, color: 'white', fontWeight: '900', fontSize: 20 },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  desktopLabel: { display: 'none', color: 'white', fontSize: 14, fontWeight: '700' },
  headerButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 20, paddingBottom: 36 }, search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#F2F0F0', borderRadius: 13, paddingLeft: 14 },
  searchInput: { flex: 1, minHeight: 48, color: COLORS.text, fontSize: 15 }, clear: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  groupActions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  groupAction: { flex: 1, minHeight: 48, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: COLORS.border, borderRadius: 13, paddingHorizontal: 10 },
  groupActionText: { color: COLORS.primary, fontWeight: '800', fontSize: 13 },
  filters: { flexDirection: 'row', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginVertical: 18 },
  filter: { minHeight: 48, paddingHorizontal: 18, borderRadius: 24, borderWidth: 1, borderColor: COLORS.primary, justifyContent: 'center' },
  selected: { backgroundColor: COLORS.primary }, filterText: { color: COLORS.primary, fontWeight: '700', fontSize: 14 }, selectedText: { color: 'white' },
  refresh: { minHeight: 48, paddingHorizontal: 10, justifyContent: 'center', marginLeft: 'auto' }, disabled: { opacity: 0.5 },
  notice: { gap: 12, marginBottom: 16 }, error: { color: COLORS.primary, lineHeight: 22 }, muted: { color: COLORS.muted, fontSize: 14, lineHeight: 21 },
  button: { minHeight: 48, borderWidth: 1, borderColor: COLORS.primary, borderRadius: 12, padding: 12, alignItems: 'center', justifyContent: 'center' }, loading: { marginVertical: 20 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', borderBottomWidth: 1, borderColor: COLORS.border },
  openChat: { flex: 1, minWidth: 0, flexDirection: 'row', gap: 12, alignItems: 'center', paddingVertical: 16 },
  avatar: { width: 50, height: 50, borderRadius: 25, backgroundColor: COLORS.pink, alignItems: 'center', justifyContent: 'center' }, initials: { color: COLORS.primary, fontWeight: '800', fontSize: 17 },
  body: { flex: 1 }, topRow: { gap: 4, marginBottom: 6, alignItems: 'flex-start' }, name: { flex: 1, color: COLORS.text, fontSize: 16, fontWeight: '600' },
  bold: { fontWeight: '800' }, time: { color: COLORS.muted, fontSize: 12 }, groupMeta: { color: COLORS.primary, fontSize: 12, fontWeight: '700', marginBottom: 3 }, preview: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
  unread: { minWidth: 24, padding: 5, borderRadius: 15, backgroundColor: COLORS.primary, alignItems: 'center' }, unreadText: { color: 'white', fontSize: 11, fontWeight: '800' },
  footer: { gap: 12, marginTop: 20 },
});
