import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { useConfirmation } from '@/context/ConfirmationProvider';
import { loadRequestContact, startRequestContactConversation } from '../lib/requestContacts';
import RatingSummary from './RatingSummary';
import { SfuVerificationBadge } from './SfuVerificationBadge';

type Props = {
  requestId: string;
  profileId: string;
  role: 'poster' | 'helper';
  revision?: string;
  compact?: boolean;
  variant?: 'poster' | 'icon' | 'message';
  displayName?: string | null;
  onOpen?: () => void;
};
type Contact = Awaited<ReturnType<typeof loadRequestContact>>;

export default function RequestContact(props: Props) {
  const { user } = useAuth();
  return user && user.id !== props.profileId ? <ContactCard key={`${user.id}:${props.requestId}:${props.profileId}:${props.revision ?? ''}:${props.variant ?? ''}`}
    {...props} userId={user.id} /> : null;
}

function ContactCard({ userId, requestId, profileId, role, compact = false, variant, displayName, onOpen }: Props & { userId: string }) {
  const router = useRouter();
  const confirm = useConfirmation();
  const actionOnly = variant === 'icon' || variant === 'message';
  const [contact, setContact] = useState<Contact | null>(null);
  const [loading, setLoading] = useState(!actionOnly);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [openError, setOpenError] = useState('');
  const focused = useRef(false);
  const foreground = useRef(AppState.currentState === 'active');
  const epoch = useRef(0);
  const reading = useRef<object | null>(null);
  const openingOperation = useRef<object | null>(null);

  const load = useCallback(async () => {
    // Standalone buttons never display profile fields. Resolve the active
    // assignment and authorize the chat at tap time, even on a stale card.
    if (actionOnly || !focused.current || !foreground.current || reading.current) return;
    const operation = {};
    const started = epoch.current;
    reading.current = operation; setLoading(true); setError('');
    try {
      const result = await loadRequestContact(userId, requestId, profileId);
      if (focused.current && foreground.current && epoch.current === started) setContact(result);
    } catch {
      if (focused.current && foreground.current && epoch.current === started) {
        setContact(null);
        setError('Unable to load this contact. Check your connection or refresh the request.');
      }
    } finally {
      if (reading.current === operation) { reading.current = null; setLoading(false); }
    }
  }, [actionOnly, userId, requestId, profileId]);

  useFocusEffect(useCallback(() => {
    focused.current = true; foreground.current = AppState.currentState === 'active'; ++epoch.current;
    setContact(null); setOpenError(''); void load();
    return () => {
      focused.current = false; ++epoch.current; reading.current = null;
      openingOperation.current = null; setOpening(false);
    };
  }, [load]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      foreground.current = next === 'active';
      if (!foreground.current) {
        ++epoch.current; reading.current = null;
        setContact(null); setOpenError('');
        openingOperation.current = null; setOpening(false);
      }
      else if (focused.current) void load();
    });
    return () => subscription.remove();
  }, [load]);

  const open = async () => {
    if (!focused.current || !foreground.current || reading.current || openingOperation.current || (!actionOnly && !contact)) return;
    const operation = {};
    const started = epoch.current;
    openingOperation.current = operation; setOpening(true); setOpenError('');
    try {
      const conversationId = await startRequestContactConversation(userId, requestId, profileId);
      if (focused.current && foreground.current && epoch.current === started) {
        onOpen?.();
        router.push({ pathname: '/messages/[id]', params: { id: conversationId } });
      }
    } catch {
      if (focused.current && foreground.current && epoch.current === started) {
        if (variant === 'message') {
          confirm('Couldn’t open chat', 'Check your connection and refresh the request', 'Close', {
            text: 'Try again', onPress: () => { if (epoch.current === started) void open(); },
          });
        } else setOpenError('Unable to open this chat. Check your connection and try again.');
      }
    } finally {
      if (openingOperation.current === operation) { openingOperation.current = null; setOpening(false); }
    }
  };

  // Helper icons can be inside a native sheet. A second modal can be
  // refused on iOS and leave the global confirmation queue blocked.
  if (variant === 'icon' && openError) {
    const failedAt = epoch.current;
    return <View style={styles.retry}>
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>{openError}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`Try again to message ${displayName || role}`}
        style={styles.button} onPress={() => { if (failedAt === epoch.current) void open(); }}>
        <Text style={styles.buttonText}>Try again</Text>
      </Pressable>
    </View>;
  }
  if (actionOnly) {
    const iconOnly = variant === 'icon';
    return <Pressable accessibilityRole="button" accessibilityLabel={`Message ${displayName || role}`}
      disabled={opening} accessibilityState={{ disabled: opening, busy: opening }} onPress={() => { void open(); }}
      style={({ pressed }) => [styles.action, iconOnly ? styles.icon : styles.message, pressed && styles.pressed]}>
      {opening ? <ActivityIndicator color="#9B1C31" /> :
        <Ionicons name="chatbubble-ellipses-outline" color="#9B1C31" size={iconOnly ? 22 : 19} accessible={false} />}
      {!iconOnly && <Text style={styles.buttonText}>{opening ? 'Opening' : 'Message'}</Text>}
    </Pressable>;
  }
  const contactName = contact && <View style={styles.nameRow}>
    <Text style={styles.name}>{contact.displayName}</Text>
    {role === 'poster' && typeof contact.isSfuVerified === 'boolean' && (
      <SfuVerificationBadge verified={contact.isSfuVerified} compact />
    )}
  </View>;
  if (variant === 'poster') {
    return <View style={styles.poster}>
      <Text style={styles.posterLabel}>Posted by</Text>
      {loading && <ActivityIndicator accessibilityLabel="Loading request poster" color="#9B1C31" />}
      {contact && !loading && <View style={styles.profileRow}>
        <View style={styles.initials} accessible={false} aria-hidden>
          <Text style={styles.initialLetters}>{contact.displayName.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()}</Text>
        </View>
        <View style={styles.identity}>
          {contactName}
          {(!!contact.major || !!contact.yearOfStudy) && <View style={styles.meta}>
            {!!contact.major && <Text style={styles.detail}>{contact.major}</Text>}
            {!!contact.yearOfStudy && <Text style={styles.detail}>Year {contact.yearOfStudy}</Text>}
          </View>}
        </View>
        <RatingSummary profileId={profileId} requestId={requestId} compact />
      </View>}
      {!!error && <Pressable accessibilityRole="button" disabled={loading} style={styles.button} onPress={() => { void load(); }}>
        <Text style={styles.buttonText}>Retry poster details</Text>
      </Pressable>}
    </View>;
  }
  const disabled = loading || opening || !contact;
  return <View style={styles.content}>
    {!compact && <Text style={styles.title}>{role === 'poster' ? 'Request poster' : 'Helper'}</Text>}
    {loading && <ActivityIndicator accessibilityLabel={`Loading ${role} contact`} color="#9B1C31" />}
    {contact && !compact && <>
      {contactName}
      <View>
        {!!contact.major && <Text style={styles.description}>{contact.major}</Text>}
        {!!contact.yearOfStudy && <Text style={styles.description}>Year {contact.yearOfStudy}</Text>}
      </View>
      <Text style={styles.description}>You can ask questions here before offering help.</Text>
    </>}
    {!!error && <>
      <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <Pressable accessibilityRole="button" disabled={loading || opening} style={styles.button} onPress={() => { void load(); }}><Text style={styles.buttonText}>Retry contact</Text></Pressable>
    </>}
    {!!openError && <Text accessibilityRole="alert" style={styles.error}>{openError}</Text>}
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} style={[styles.button, disabled && styles.disabled]}
      onPress={() => { void open(); }}><Text style={styles.buttonText}>{opening ? 'Opening chat…' : role === 'poster' ? 'Message poster' : 'Message helper'}</Text></Pressable>
  </View>;
}

const styles = StyleSheet.create({
  poster: { gap: 9, paddingTop: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#E4DADA' },
  posterLabel: { fontSize: 13, fontWeight: '600', color: '#695F60' },
  profileRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  initials: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#FBECEE', alignItems: 'center', justifyContent: 'center' },
  initialLetters: { color: '#9B1C31', fontSize: 16, fontWeight: '700' },
  identity: { flexGrow: 1, flexShrink: 1, flexBasis: 100, minWidth: 0, gap: 3 },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 5, rowGap: 2 },
  meta: { flexWrap: 'wrap', flexDirection: 'row', columnGap: 10, rowGap: 2 },
  detail: { color: '#635C5C', fontSize: 13, flexShrink: 1 },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  retry: { width: '100%', gap: 8, paddingVertical: 6 },
  pressed: { backgroundColor: '#FBECEE' },
  icon: { width: 48, height: 48, borderRadius: 24 },
  message: { minHeight: 50, padding: 10, borderRadius: 15, borderWidth: 1, borderColor: '#DBC4C8' },
  content: { gap: 12 }, title: { color: '#2B2525', fontWeight: '800', fontSize: 18 },
  name: { color: '#2B2525', fontWeight: '700', fontSize: 16, flexShrink: 1 },
  description: { color: '#635C5C', fontSize: 15, lineHeight: 22 },
  error: { color: '#9B1C31', lineHeight: 22 }, button: { borderWidth: 1, borderColor: '#9B1C31', borderRadius: 14, minHeight: 44, padding: 12, alignItems: 'center' },
  buttonText: { color: '#9B1C31', fontWeight: '700', fontSize: 15 }, disabled: { opacity: .45 },
});
