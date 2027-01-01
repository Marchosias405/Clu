import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useConfirmation } from '@/context/ConfirmationProvider';
import type { OfferAction, RequestOffer, TeamAction } from '../lib/offers';
import { isTakingOffers } from '../lib/requests';
import type { CampusRequest } from '../types';
import RatingSummary from './RatingSummary';
import RequestContact from './RequestContact';
import { SfuVerificationBadge } from './SfuVerificationBadge';

type Props = {
  request: CampusRequest;
  owner: boolean;
  rows: RequestOffer[];
  ready: boolean;
  hasMore: boolean;
  userId: string;
  revision: number;
  disclosure: string;
  draft: string;
  setDraft: (value: string) => void;
  decide: (action: OfferAction, offer: RequestOffer) => void;
  team: (action: TeamAction, offer?: RequestOffer, outgoing?: RequestOffer) => void;
  submit: (message: string, previous?: RequestOffer) => void;
};

const fullName = (o: RequestOffer) => o.helper_display_name?.trim() || 'Campus helper';
const firstName = (o: RequestOffer) => o.helper_display_name?.trim().split(/\s+/)[0] || 'helper';

function Button({ label, onPress, disabled, secondary, plain }: {
  label: string; onPress: () => void; disabled?: boolean; secondary?: boolean; plain?: boolean;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled: !!disabled }} onPress={onPress}
    style={({ pressed }) => [s.button, secondary && s.secondary, plain && s.plain, (pressed || disabled) && s.dim]}>
    <Text style={[s.buttonText, (secondary || plain) && s.red]}>{label}</Text>
  </Pressable>;
}

function Sheet({ title, close, children, scrollRef, onResize, visible = true, onDismiss }: {
  title: string; close: () => void; children: React.ReactNode;
  visible?: boolean; onDismiss?: () => void;
  scrollRef?: React.Ref<ScrollView>; onResize?: () => void;
}) {
  const insets = useSafeAreaInsets();
  return <Modal visible={visible} onDismiss={onDismiss} transparent animationType="slide" onRequestClose={close} accessibilityLabel={title}>
    <KeyboardAvoidingView style={s.overlay}
      behavior={Platform.OS === 'ios' ? 'padding' : Platform.OS === 'android' ? 'height' : undefined}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} style={StyleSheet.absoluteFill} />
      <View accessibilityViewIsModal style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <View style={s.handle} />
        <ScrollView ref={scrollRef} onLayout={onResize} keyboardShouldPersistTaps="handled" contentContainerStyle={s.actions}>
          {children}
          <Button label="Cancel" plain onPress={close} />
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

export default function RequestOfferPanel({ request, owner, rows, ready, hasMore, userId, revision, disclosure, draft, setDraft, decide, team, submit }: Props) {
  const confirm = useConfirmation();
  const { width, fontScale } = useWindowDimensions();
  const small = width / fontScale < 340;
  const [choice, setChoice] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [dismissal, setDismissal] = useState<{ offer: RequestOffer; present: () => void } | null>(null);
  const pendingDismissal = useRef<typeof dismissal>(null);
  const [compose, setCompose] = useState(false);
  const composer = useRef<ScrollView>(null);
  const messageTop = useRef(0);
  const typing = useRef(false);
  // Focus often arrives before Android finishes resizing the modal. Keep the
  // field in view on both events, even when the buttons need to scroll below it.
  const revealMessage = () => {
    if (typing.current && Platform.OS !== 'web') {
      composer.current?.scrollTo({ y: Math.max(0, messageTop.current - 8), animated: false });
    }
  };
  const close = useCallback(() => {
    typing.current = false; pendingDismissal.current = null;
    setDismissal(null); setChoice(null); setReplacing(false); setCompose(false);
  }, []);
  useFocusEffect(useCallback(() => close, [close]));
  const taking = isTakingOffers(request);
  const round = request.offerRound ?? 1;
  const selectedCount = request.selectedHelperCount ?? (request.status === 'accepted' ? 1 : 0);
  const progress = request.peopleNeeded == null ? null : `${selectedCount} of ${request.peopleNeeded} selected`;
  const price = request.points;
  const version = `${round}:${request.status}:${request.teamRevision}:${revision}`;
  const running = request.status === 'accepted' && request.teamRevision != null;

  if (!owner) {
    const mine = rows.find(o => o.offering_user_id === userId && o.request_id === request.id);
    const fresh = mine?.offer_round === round;
    const selectedLabel = selectedCount ? `${selectedCount} ${selectedCount === 1 ? 'helper' : 'helpers'} selected` : 'No helper selected';
    const helping = fresh && mine?.status === 'accepted' && request.status === 'accepted';
    const waiting = fresh && mine?.status === 'pending';
    const canSend = taking && (!mine || mine.status === 'withdrawn' || (!fresh && mine.status === 'rejected'));
    const leave = () => {
      if (!mine) return;
      confirm('Leave this request?', 'The poster will get the reserved points back. You won’t be paid.', 'Stay',
        { text: 'Leave request', style: 'destructive', onPress: () => team('leave', mine) });
    };
    const active = request.status === 'open' || request.status === 'accepted';
    return <>
      {request.ownerId && <RequestContact requestId={request.id} profileId={request.ownerId} role="poster" variant="poster" revision={version} />}
      {active && <View style={s.footer}>
        <View style={s.status}>
          <Text style={[s.state, taking && s.green]}>{taking ? 'Offers open' : 'Offers closed'}</Text>
          <Text style={s.detail}>{progress ?? selectedLabel}</Text>
        </View>
        {helping && <Text style={s.center}>You’re selected</Text>}
        {waiting && taking && <Text style={s.center}>Your offer is pending</Text>}
        {fresh && mine?.status === 'rejected' && <Text style={s.center}>Your offer was declined</Text>}
        <View style={[s.controls, small && s.stack]}>
          {request.ownerId && <View style={!small && s.grow}>
            <RequestContact requestId={request.id} profileId={request.ownerId} role="poster" variant="message" revision={version} />
          </View>}
          {canSend && <View style={!small && s.grow}><Button label={mine ? 'Offer again' : 'Offer help'} disabled={!ready} onPress={() => setCompose(true)} /></View>}
          {waiting && taking && <View style={!small && s.grow}><Button label="Withdraw offer" secondary disabled={!ready} onPress={() => decide('withdrawn', mine)} /></View>}
          {running && helping && <View style={!small && s.grow}><Button label="Leave request" secondary disabled={!ready} onPress={leave} /></View>}
        </View>
      </View>}
      {compose && canSend && <Sheet title="Offer help" close={close} scrollRef={composer} onResize={revealMessage}>
        <Text style={s.heading}>Offer help for {price} pts?</Text>
        <Text style={s.body}>{disclosure} You get the points when the poster confirms completion.</Text>
        <TextInput accessibilityLabel="Optional offer message" style={s.input} multiline maxLength={1000} value={draft}
          onLayout={event => { messageTop.current = event.nativeEvent.layout.y; revealMessage(); }}
          onFocus={() => { typing.current = true; revealMessage(); }} onBlur={() => { typing.current = false; }}
          onChangeText={setDraft} placeholder="Add a message (optional)" placeholderTextColor="#6f6262" textAlignVertical="top" />
        <Button label="Confirm offer" disabled={!ready} onPress={() => { close(); submit(draft, mine); }} />
      </Sheet>}
    </>;
  }

  const atCapacity = request.peopleNeeded != null && selectedCount >= request.peopleNeeded;
  const teamEnabled = request.teamRevision !== undefined && (request.status === 'open' || request.teamRevision != null);
  const selected: RequestOffer[] = [], pending: RequestOffer[] = [];
  for (const offer of rows) {
    if (offer.request_id !== request.id || offer.offer_round !== round || offer.request_points !== price) continue;
    if (offer.status === 'accepted') selected.push(offer);
    else if (offer.status === 'pending') pending.push(offer);
  }
  const matches = selected.length === selectedCount;
  const chosen = dismissal?.offer ?? selected.find(o => o.id === choice) ?? pending.find(o => o.id === choice);
  const afterSheet = (present: () => void) => {
    if (!chosen || pendingDismissal.current) return;
    if (Platform.OS !== 'ios') {
      close();
      present();
      return;
    }
    // Keep the sheet mounted with visible=false until iOS finishes dismissal.
    pendingDismissal.current = { offer: chosen, present };
    setDismissal(pendingDismissal.current);
  };
  const finishDismissal = () => {
    if (!dismissal || pendingDismissal.current !== dismissal) return;
    close();
    dismissal.present();
  };
  const confirmReplace = (incoming: RequestOffer, outgoing: RequestOffer) => afterSheet(() => {
    confirm(`Replace ${fullName(outgoing)}?`, `${fullName(incoming)} takes their place. The same ${price} points stay reserved. ${fullName(outgoing)} returns to the offer list.`,
      'Keep helper', { text: 'Replace helper', onPress: () => team('replace', incoming, outgoing) });
  });
  const remove = (offer: RequestOffer) => afterSheet(() => {
    confirm(`Remove ${fullName(offer)}?`, `This releases ${price} points without paying the helper.${taking ? ' Their offer will be available again.' : ''}`, 'Keep helper',
      { text: 'Remove helper', style: 'destructive', onPress: () => team('remove', offer) });
  });
  const complete = () => {
    const total = price * selectedCount;
    const to = selected.length === 1 ? fullName(selected[0]) : `${selectedCount} helpers`;
    confirm(`Transfer ${total} points to ${to}?`, `${selected.map(fullName).join(', ')}${selectedCount === 1 ? ' gets' : ' each get'} ${price} points. This completes the request and closes all other offers.`,
      'Go back', { text: 'Confirm and transfer', onPress: () => team('complete') });
  };

  const row = (offer: RequestOffer, inSheet = false) => {
    const name = fullName(offer);
    const picked = offer.status === 'accepted';
    const contents = <>
      <View style={[s.avatar, small && s.smallAvatar, picked && s.pickedAvatar]} accessible={false} aria-hidden>
        <Text style={s.initials}>{name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()}</Text>
        {picked && <View style={s.check}><Ionicons name="checkmark-circle" size={19} color="#247453" /></View>}
      </View>
      <View style={s.identity}>
        <View style={s.nameRow}>
          <Text style={s.name}>{name}</Text>
          {typeof offer.helper_is_sfu_verified === 'boolean' && (
            <SfuVerificationBadge verified={offer.helper_is_sfu_verified} compact={!inSheet} />
          )}
        </View>
        <View style={s.meta}>
          {!!offer.helper_major && <Text style={s.detail}>{offer.helper_major}</Text>}
          {!!offer.helper_year && <Text style={s.detail}>Year {offer.helper_year}</Text>}
        </View>
      </View>
      <View style={s.rating}>
        {inSheet && <Text style={s.detail}>Reliability</Text>}
        <RatingSummary key={`${offer.offering_user_id}:${revision}`} profileId={offer.offering_user_id} requestId={request.id} compact />
      </View>
    </>;
    return <View key={offer.id} style={[s.row, !inSheet && picked && s.picked, !inSheet && !picked && s.hairline]}>
      {inSheet ? <View style={s.profile}>{contents}</View> :
        <Pressable accessibilityRole="button" accessibilityHint="View offer and actions" disabled={!ready}
          style={({ pressed }) => [s.profile, pressed && s.dim]} onPress={() => setChoice(offer.id)}>{contents}</Pressable>}
      <RequestContact requestId={request.id} profileId={offer.offering_user_id} role="helper" variant="icon"
        displayName={name} revision={version} onOpen={close} />
    </View>;
  };

  return <View>
    {(progress || selectedCount > 0 || selected.length > 0) && <>
      <Text accessibilityRole="header" style={s.heading}>{progress ?? 'Selected'}</Text>
      {selected.map(offer => row(offer))}
      {ready && !matches && <Text style={s.body}>{hasMore ? 'Load the remaining helpers before completing this request.' : 'Pull down to refresh the selected helpers.'}</Text>}
      {running && matches && <View style={s.finish}>
        <Button label="Confirm completion" secondary disabled={!ready} onPress={complete} />
      </View>}
    </>}
    {taking && <View style={selectedCount ? s.pending : null}>
      <View style={s.sectionTitle}>
        <Text accessibilityRole="header" style={s.heading}>Offering help</Text>
        {ready && <Text style={s.body}>({pending.length}{hasMore ? '+' : ''})</Text>}
      </View>
      {pending.map(offer => row(offer))}
      {ready && !pending.length && !hasMore && <Text style={s.body}>{selectedCount ? 'No other offers yet' : 'New offers will appear here'}</Text>}
    </View>}
    {!taking && <Text style={s.body}>Offers closed</Text>}
    {chosen && <Sheet title={fullName(chosen)} close={close} visible={!dismissal} onDismiss={finishDismissal}>
      {row(chosen, true)}
      {!!chosen.message && <Text style={s.body}>{chosen.message}</Text>}
      {chosen.status === 'pending' && taking && !replacing && <>
        {!atCapacity && <Button label={`Add ${firstName(chosen)} for ${price} pts`} disabled={!ready || !matches}
          onPress={() => {
            if (teamEnabled) { close(); team('add', chosen); }
            else afterSheet(() => decide('accepted', chosen));
          }} />}
        {running && !!selected.length && <Button secondary={!atCapacity} disabled={!ready || !matches}
          label={selected.length === 1 ? `Replace ${firstName(selected[0])}` : 'Replace a helper'}
          onPress={() => selected.length === 1 ? confirmReplace(chosen, selected[0]) : setReplacing(true)} />}
        <Button label="Decline offer" plain disabled={!ready} onPress={() => afterSheet(() => decide('rejected', chosen))} />
      </>}
      {chosen.status === 'pending' && taking && replacing && selected.map(o =>
        <Button key={o.id} secondary label={`Replace ${fullName(o)}`} disabled={!ready || !matches} onPress={() => confirmReplace(chosen, o)} />)}
      {chosen.status === 'accepted' && running && <Button label="Remove helper" secondary disabled={!ready} onPress={() => remove(chosen)} />}
    </Sheet>}
  </View>;
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  status: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12, justifyContent: 'center' },
  state: { fontSize: 14, fontWeight: '700', color: '#635C5C' },
  green: { color: '#1C704D' },
  center: { textAlign: 'center', fontWeight: '600', color: '#2B2525' },
  sectionTitle: { flexDirection: 'row', gap: 7, alignItems: 'baseline' },
  heading: { fontSize: 18, fontWeight: '700', color: '#2B2525', marginBottom: 10 },
  identity: { flexGrow: 1, flexShrink: 1, flexBasis: 132, minWidth: 0 },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 5, rowGap: 2 },
  name: { fontSize: 16, fontWeight: '700', color: '#2B2525', flexShrink: 1 },
  meta: { flexDirection: 'row', columnGap: 9, rowGap: 2, flexWrap: 'wrap', marginTop: 4 },
  detail: { fontSize: 13, color: '#635C5C', flexShrink: 1 },
  body: { fontSize: 15, color: '#635C5C', lineHeight: 22 },
  pending: { marginTop: 24 },
  finish: { marginTop: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: 82, gap: 4 },
  picked: { backgroundColor: '#F8F5F5', borderRadius: 16, paddingHorizontal: 8, marginHorizontal: -8, marginBottom: 6 },
  hairline: { borderBottomColor: '#ECE3E3', borderBottomWidth: 1 },
  profile: { flex: 1, alignItems: 'center', gap: 10, flexDirection: 'row', flexWrap: 'wrap', paddingVertical: 14 },
  avatar: { backgroundColor: '#F7E2DC', borderRadius: 24, width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  pickedAvatar: { backgroundColor: '#E2E8F0' },
  smallAvatar: { height: 36, width: 36 },
  check: { position: 'absolute', bottom: -2, right: -2, backgroundColor: 'white', borderRadius: 11 },
  initials: { fontSize: 15, fontWeight: '700', color: '#543437' },
  rating: { alignItems: 'flex-end', gap: 3 },
  footer: { borderTopWidth: 1, borderColor: '#ECE3E3', marginTop: 20, paddingTop: 14, gap: 12 },
  controls: { flexDirection: 'row', alignItems: 'stretch', gap: 10 },
  stack: { flexDirection: 'column' },
  button: { borderRadius: 14, backgroundColor: '#9B1C31', paddingHorizontal: 12, paddingVertical: 12, minHeight: 49, alignItems: 'center', justifyContent: 'center' },
  secondary: { borderColor: '#d9b3b9', borderWidth: 1, backgroundColor: 'white' },
  plain: { backgroundColor: 'transparent', minHeight: 44, paddingVertical: 8 },
  buttonText: { color: 'white', fontWeight: '700', fontSize: 16, textAlign: 'center' },
  red: { color: '#9B1C31' },
  dim: { opacity: 0.55 },
  input: { minHeight: 96, maxHeight: 128, padding: 12, borderWidth: 1, borderColor: '#BDB3B3', borderRadius: 12, color: '#2B2525', fontSize: 16 },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(43,20,26,0.34)' },
  sheet: { backgroundColor: 'white', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, maxHeight: '90%', width: '100%', maxWidth: 560, alignSelf: 'center' },
  handle: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', backgroundColor: '#E6DCDC', marginVertical: 12 },
  actions: { gap: 10, paddingVertical: 6 },
});
