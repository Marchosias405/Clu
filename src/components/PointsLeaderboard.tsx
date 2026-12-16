import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, Image, Modal, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useProfile } from '@/context/ProfileContext';
import { useLeaderboard } from '@/hooks/useLeaderboard';
import { useMotionAllowed } from '@/lib/motionPreference';
import type { Leaderboard, LeaderboardEntry } from '@/lib/leaderboard';
import { LeaderboardRaccoon } from './LeaderboardRaccoon';
import { LoadingSkeleton } from './LoadingState';
import ScreenHeader from './ScreenHeader';
import { SfuVerificationBadge } from './SfuVerificationBadge';
import { TabRaccoon } from './TabRaccoon';

const red = '#9B1C31', ink = '#2B2525', muted = '#635C5C', edge = '#ECE3E3', blush = '#FBECEC';
const anonymous = 'Anonymous User';
const format = (points: number) => points.toLocaleString('en-CA');

function Portrait({ name, url, size }: { name: string | null; url?: string; size: number }) {
  const [failed, setFailed] = useState<string>();
  const initials = name?.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
  return (
    <View style={[s.portrait, { width: size, height: size }, !name && s.locked]} accessible={false}>
      {!name ? <Ionicons name="lock-closed-outline" size={size * 0.44} color={muted} />
        : url && failed !== url
          ? <Image source={{ uri: url }} style={StyleSheet.absoluteFill} onError={() => setFailed(url)} />
          : <Text allowFontScaling={false} style={{ color: red, fontWeight: '800', fontSize: size * 0.34 }}>{initials}</Text>}
    </View>
  );
}

function Standing({ entry, url, width, busy, open }: {
  entry: LeaderboardEntry; url?: string; width: number; busy: boolean; open: (id: string) => void;
}) {
  const { rank, profile_id: id, display_name: name, major, points, is_sfu_verified: verified } = entry;
  const winner = rank === 1;
  const { fontScale } = useWindowDimensions();
  const narrow = width / fontScale < (winner ? 335 : 163);
  const label = name || anonymous;
  const program = major || 'Major not listed';
  const text = 'Rank ' + rank + ', ' + label + (verified ? ', SFU verified' : '') + ', ' + program + ', ' + format(points) + ' points';
  const content = <>
    {!winner && <View style={[s.tag, rank === 2 && s.silver, rank === 3 && s.bronze]}>
      <Text style={s.number}>#{rank}</Text>
    </View>}
    {!winner && id && <View style={s.arrow}><Ionicons name="chevron-forward" color={muted} size={16} /></View>}
    <Portrait name={id ? name : null} url={url} size={winner ? (narrow ? 46 : 65) : (narrow ? 46 : 56)} />
    <View style={[s.identity, winner && s.winnerIdentity]}>
      {winner && <Text style={s.first}>1ST PLACE</Text>}
      <View style={s.nameRow}>
        <Text style={[s.name, narrow && s.smaller, winner && s.left, winner && !narrow && name && s.winnerName]}>{label}</Text>
        {verified && <SfuVerificationBadge verified compact />}
      </View>
      <Text style={[s.major, winner && s.left]}>{program}</Text>
      <View style={s.points}>
        <View style={s.coin}><Ionicons name="sparkles" color="#8C4D08" size={11} /></View>
        <Text style={[s.total, winner && s.winnerTotal]}>{format(points)} <Text style={s.units}>pts</Text></Text>
      </View>
    </View>
    {winner && <View style={s.mascot}><LeaderboardRaccoon size={narrow ? 80 : Math.min(125, width * 0.31)} /></View>}
  </>;
  const style = [s.tile, entry.is_self && s.mine, winner && s.winner];
  return id ? (
    <Pressable accessibilityRole="button" accessibilityLabel={text} accessibilityHint="Open profile"
      disabled={busy} onPress={() => open(id)} style={({ pressed }) => [...style, pressed && s.pressed]}>
      {content}
    </Pressable>
  ) : <View accessible accessibilityLabel={text} style={style}>{content}</View>;
}

function BoardSheet({ title, locked, close, children }: {
  title: string; locked: boolean; close: () => void; children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const motion = useMotionAllowed();
  return (
    <Modal transparent visible animationType={motion ? 'fade' : 'none'} onRequestClose={() => { if (!locked) close(); }}>
      <View style={[s.overlay, { paddingTop: insets.top + 12 }]}>
        <Pressable accessible={false} disabled={locked} style={StyleSheet.absoluteFill} onPress={close} />
        <View style={s.sheet} accessibilityViewIsModal>
          <ScrollView contentContainerStyle={[s.sheetBody, { paddingBottom: Math.max(22, insets.bottom + 12) }]}>
            <View style={s.between}>
              <Text accessibilityRole="header" style={s.sheetTitle}>{title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" disabled={locked} onPress={close} style={s.close}>
                <Ionicons name="close" size={22} color={ink} />
              </Pressable>
            </View>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function ProfileSheet({ entry, url, busy, messaging, close, message }: {
  entry: LeaderboardEntry; url?: string; busy: boolean; messaging: boolean; close: () => void; message: (id: string) => void;
}) {
  const { profile_id: id, display_name: name, year_of_study: year, interests } = entry;
  if (!id || !name) return null;
  return (
    <BoardSheet title="Student profile" locked={messaging} close={close}>
      <View style={s.student}>
        <Portrait name={name} url={url} size={80} />
        <View style={[s.nameRow, s.studentNameRow]}>
          <Text style={s.studentName}>{name}</Text>
          {entry.is_sfu_verified && <SfuVerificationBadge verified />}
        </View>
        <View style={s.score}>
          <Text style={s.scoreText}>#{entry.rank}</Text>
          <Ionicons name="sparkles" color="#8C4D08" size={15} />
          <Text style={s.scoreText}>{format(entry.points)} points</Text>
        </View>
      </View>
      <View style={s.details}>
        <View style={s.fill}>
          <Text style={s.hint}>Major</Text>
          <Text style={s.optionTitle}>{entry.major || 'Not listed'}</Text>
        </View>
        <View style={s.fill}>
          <Text style={s.hint}>Year of study</Text>
          <Text style={s.optionTitle}>{year ? 'Year ' + year : 'Not listed'}</Text>
        </View>
      </View>
      <Text style={s.caption}>INTERESTS</Text>
      <View style={s.interests}>
        {interests?.length ? interests.map(label => <Text key={label} style={s.interest}>{label}</Text>)
          : <Text style={s.hint}>No interests listed</Text>}
      </View>
      {!entry.is_self && <Pressable accessibilityRole="button" disabled={busy} style={[s.save, busy && s.pressed]}
        onPress={() => message(id)}>
        {messaging ? <ActivityIndicator color="white" /> : <Ionicons name="chatbubble-outline" color="white" size={18} />}
        <Text style={s.white}>{messaging ? 'Opening chat…' : 'Message'}</Text>
      </Pressable>}
    </BoardSheet>
  );
}

function PrivacySheet({ board, saving, close, save }: {
  board: Leaderboard; saving: boolean; close: () => void; save: (privateMode: boolean) => void;
}) {
  const { profile } = useProfile();
  const [draft, setDraft] = useState(board.identity_private);
  const mine = board.entries.find(e => e.is_self);
  const showName = !draft && profile?.displayName ? profile.displayName : null;
  function option(privateMode: boolean, title: string, hint: string) {
    const selected = draft === privateMode;
    return (
      <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: saving }}
        disabled={saving} onPress={() => setDraft(privateMode)} style={[s.option, selected && s.selected]}>
        <Ionicons name={privateMode ? 'lock-closed-outline' : 'person-outline'} size={20} color={red} />
        <View style={s.fill}><Text style={s.optionTitle}>{title}</Text><Text style={s.hint}>{hint}</Text></View>
        <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} color={selected ? red : muted} size={20} />
      </Pressable>
    );
  }
  return (
    <BoardSheet title="Leaderboard privacy" locked={saving} close={close}>
      <Text style={s.hint}>This setting only changes the leaderboard. Your profile visibility and four-hour cooldown stay the same.</Text>
      <View accessibilityRole="radiogroup" style={s.options}>
        {option(false, 'Show my name', 'Show my name, major and points. If I share my profile, SFU-verified students who share theirs can also open it and message me.')}
        {option(true, 'Keep my identity private', 'Show Anonymous User above my major. My rank and points stay visible, with no profile link.')}
      </View>
      {!draft && !profile?.isDiscoverable && <Text style={s.hint}>Your profile is hidden. Students can see your name, major and points, but can’t open your profile or message you here.</Text>}
      <Text style={s.caption}>{mine ? 'HOW OTHER STUDENTS SEE YOU' : 'WHEN YOU REACH THE TOP 50'}</Text>
      <View style={s.preview} accessibilityLiveRegion="polite">
        {mine && <Text style={s.number}>#{mine.rank}</Text>}
        <Portrait name={profile?.isDiscoverable ? showName : null} size={38} />
        <View style={s.fill}>
          <Text style={s.optionTitle}>{showName || anonymous}</Text>
          <Text style={s.hint}>{mine?.major || profile?.major || 'Major not listed'}</Text>
          {mine && <Text style={s.previewPoints}>{format(mine.points)} pts</Text>}
        </View>
      </View>
      <Pressable accessibilityRole="button" disabled={saving} style={[s.save, saving && s.pressed]}
        onPress={() => draft === board.identity_private ? close() : save(draft)}>
        {saving && <ActivityIndicator color="white" />}
        <Text style={s.white}>{saving ? 'Saving…' : 'Save preference'}</Text>
      </Pressable>
    </BoardSheet>
  );
}

export function PointsLeaderboard({ userId, onBack }: { userId: string; onBack: () => void }) {
  const { board, photos, notice, pending, editing, setEditing, run, refresh, selected, closeProfile } = useLeaderboard(userId);
  const { width, fontScale } = useWindowDimensions();
  const motion = useMotionAllowed();
  const scroll = useRef<ScrollView>(null);
  const rowPositions = useRef(new Map<number, number>());
  const mine = board?.entries.find(row => row.is_self);
  const innerWidth = Math.min(640, width) - 32;
  const cols = innerWidth / fontScale < 266 ? 1 : 2;
  const rows: LeaderboardEntry[][] = [];
  const entries = board?.entries ?? [];
  for (let i = 0; i < entries.length; i += i === 0 ? 1 : cols) {
    rows.push(entries.slice(i, i + (i === 0 ? 1 : cols)));
  }
  const busy = pending !== null;
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => sub.remove();
  }, [onBack]));

  return (
    <View style={s.page}>
      <TabRaccoon scene="requests" />
      <ScreenHeader tab="requests" rowID="clu-leaderboard-header">
        <Pressable accessibilityRole="button" accessibilityLabel="Back to requests" style={s.toolbar} onPress={onBack}>
          <Ionicons name="chevron-back" color="white" size={21} /><Text style={s.white}>Requests</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Leaderboard privacy" style={[s.toolbar, s.privacy, (!board || busy) && s.pressed]}
          disabled={!board || busy} onPress={() => setEditing(true)}>
          {pending?.kind === 'open' ? <ActivityIndicator accessibilityLabel="Checking profile access" color="white" />
            : <Ionicons name={board?.identity_private ? 'lock-closed-outline' : 'eye-outline'} color="white" size={18} />}
          <Text style={s.white}>Privacy</Text>
        </Pressable>
      </ScreenHeader>
      {!!notice && <Text accessibilityRole="alert" style={s.notice}>{notice}</Text>}
      <ScrollView ref={scroll} style={s.fill} contentContainerStyle={s.content}
        refreshControl={<RefreshControl refreshing={!!board && pending?.kind === 'refresh'} onRefresh={refresh} tintColor={red} />}>
        <View>
          <Text accessibilityRole="header" style={s.title}>Leaderboard</Text>
          <Text style={s.hint}>Top 50 by total points</Text>
        </View>
        {!board && !notice && <LoadingSkeleton variant="people" label="Loading leaderboard…" />}
        {!board && !!notice && <Pressable accessibilityRole="button" style={s.save} onPress={refresh}><Text style={s.white}>Try again</Text></Pressable>}
        {board && !entries.length && <Text style={s.empty}>No students ranked yet.</Text>}
        {rows.map(row => (
          <View key={row[0].rank} style={s.gridRow}
            onLayout={e => rowPositions.current.set(row[0].rank, e.nativeEvent.layout.y)}>
            {row.map(item => <Standing key={item.rank} entry={item} busy={busy}
              url={item.avatar_path ? photos.get(item.avatar_path) : undefined}
              width={(innerWidth - (row.length - 1) * 12) / row.length}
              open={profileId => { void run({ kind: 'open', profileId }); }} />)}
          </View>
        ))}
        {entries.length === 50 && <Text style={s.end}>End of the top 50</Text>}
      </ScrollView>
      {mine && <View style={s.pinArea}>
        <Pressable accessibilityRole="button" accessibilityLabel={'Jump to your rank, number ' + mine.rank + ', ' + format(mine.points) + ' points'}
          style={s.pin} onPress={() => {
            const first = rows.find(row => row.includes(mine))?.[0];
            const y = first && rowPositions.current.get(first.rank);
            if (y !== undefined) scroll.current?.scrollTo({ y: mine.rank === 1 ? 0 : Math.max(0, y - 16), animated: motion });
          }}>
          <Text style={s.myRank}>#{mine.rank}</Text>
          <View style={s.fill}><Text style={s.white}>Your rank</Text>
            <Text style={s.pinSub}>{mine.display_name ? 'Name visible' : 'Anonymous'}</Text></View>
          <Text style={s.white}>{format(mine.points)} pts</Text>
          <Ionicons name="locate-outline" color="white" size={20} />
        </Pressable>
      </View>}
      {selected && <ProfileSheet entry={selected} url={selected.avatar_path ? photos.get(selected.avatar_path) : undefined}
        busy={busy} messaging={pending?.kind === 'message'} close={closeProfile}
        message={profileId => { void run({ kind: 'message', profileId }); }} />}
      {editing && board && <PrivacySheet key={board.revision} board={board} saving={pending?.kind === 'save'}
        close={() => setEditing(false)}
        save={value => { void run({ kind: 'save', private: value, revision: board.revision }); }} />}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: 'white' },
  fill: { flex: 1, minWidth: 0 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44, maxWidth: '50%' },
  privacy: { marginLeft: 16 },
  white: { fontSize: 14, fontWeight: '800', color: 'white', flexShrink: 1 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', padding: 16, paddingBottom: 36, gap: 12 },
  title: { fontSize: 28, fontWeight: '900', letterSpacing: -0.9, color: ink },
  hint: { color: muted, fontSize: 13, lineHeight: 18, marginTop: 3 },
  gridRow: { flexDirection: 'row', gap: 12, alignItems: 'stretch' },
  tile: {
    flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, minWidth: 0,
    backgroundColor: 'rgba(255,255,255,0.66)', paddingHorizontal: 7, paddingVertical: 18,
    borderWidth: 1, borderColor: edge, borderRadius: 18,
  },
  pressed: { opacity: 0.65 },
  mine: { backgroundColor: 'rgba(251,236,236,0.82)', borderColor: '#D8949C' },
  winner: {
    flexDirection: 'row', backgroundColor: '#FFF0CC', borderColor: '#FFDF9C',
    minHeight: 128, paddingVertical: 15, paddingHorizontal: 13, gap: 11, overflow: 'hidden',
  },
  mascot: { alignSelf: 'flex-end', marginBottom: -23, marginRight: -11 },
  identity: { alignItems: 'center', gap: 3, minWidth: 0, maxWidth: '100%' },
  winnerIdentity: { flex: 1, alignItems: 'flex-start' },
  portrait: { borderRadius: 80, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#F7DADB', borderColor: 'white', borderWidth: 2 },
  locked: { backgroundColor: '#F3EEEE' },
  nameRow: { flexDirection: 'row', gap: 4, alignItems: 'center', maxWidth: '100%' },
  name: { color: ink, textAlign: 'center', fontSize: 14, fontWeight: '800', letterSpacing: -0.3, flexShrink: 1 },
  smaller: { fontSize: 13 },
  winnerName: { fontSize: 17, textAlign: 'left' },
  major: { color: muted, fontSize: 12, fontWeight: '500', textAlign: 'center' },
  left: { textAlign: 'left' },
  first: { color: '#814008', fontSize: 11, letterSpacing: 1.3, fontWeight: '900' },
  tag: { position: 'absolute', left: 7, top: 9, paddingHorizontal: 5, paddingVertical: 3, borderRadius: 12 },
  silver: { backgroundColor: '#E3ECF5' },
  bronze: { backgroundColor: '#FADAC5' },
  number: { color: muted, fontWeight: '800', fontSize: 13 },
  arrow: { position: 'absolute', right: 9, top: 12 },
  points: { flexDirection: 'row', gap: 5, alignItems: 'center', marginTop: 5, maxWidth: '100%' },
  coin: { width: 16, height: 16, borderRadius: 8, backgroundColor: '#FFD069', borderColor: '#E99924', borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  total: { fontSize: 15, color: ink, fontWeight: '800', flexShrink: 1, fontVariant: ['tabular-nums'] },
  units: { color: muted, fontSize: 12, fontWeight: '600' },
  winnerTotal: { fontSize: 17, color: red },
  pinArea: { backgroundColor: 'white', width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 9 },
  pin: { borderRadius: 17, backgroundColor: red, paddingVertical: 10, paddingHorizontal: 16, minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 12 },
  myRank: { fontWeight: '900', color: 'white', fontSize: 18 },
  pinSub: { color: '#FFE3E7', fontSize: 12 },
  notice: { color: red, backgroundColor: blush, fontWeight: '600', fontSize: 14, lineHeight: 21, paddingHorizontal: 16, paddingVertical: 10, textAlign: 'center' },
  empty: { color: muted, paddingVertical: 42, textAlign: 'center', fontSize: 15 },
  end: { fontSize: 13, color: muted, textAlign: 'center', marginTop: 5 },
  overlay: { flex: 1, backgroundColor: 'rgba(35,15,18,0.45)', alignItems: 'center', justifyContent: 'flex-end' },
  sheet: { backgroundColor: 'white', borderTopLeftRadius: 26, borderTopRightRadius: 26, width: '100%', maxWidth: 500, maxHeight: '100%', overflow: 'hidden' },
  sheetBody: { paddingHorizontal: 19, paddingTop: 14 },
  sheetTitle: { flexShrink: 1, fontSize: 22, fontWeight: '900', letterSpacing: -0.5, color: ink },
  close: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#F6F1F1', justifyContent: 'center', alignItems: 'center' },
  student: { alignItems: 'center', paddingVertical: 18, gap: 8 },
  studentNameRow: { justifyContent: 'center', flexWrap: 'wrap', columnGap: 8 },
  studentName: { color: ink, textAlign: 'center', fontSize: 20, fontWeight: '800', flexShrink: 1 },
  score: { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: '#FFF0CC', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 7 },
  scoreText: { color: '#75410B', fontWeight: '800', fontSize: 14, flexShrink: 1 },
  details: { flexDirection: 'row', gap: 16, padding: 14, borderColor: edge, borderWidth: 1, borderRadius: 16 },
  interests: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  interest: { backgroundColor: blush, color: red, fontWeight: '600', fontSize: 13, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16 },
  options: { marginTop: 18, gap: 10 },
  option: { padding: 13, borderRadius: 16, borderWidth: 1, borderColor: edge, alignItems: 'center', flexDirection: 'row', gap: 10 },
  optionTitle: { color: ink, fontWeight: '800', fontSize: 14 },
  selected: { backgroundColor: blush, borderColor: red },
  caption: { color: muted, fontSize: 11, letterSpacing: 1.1, fontWeight: '800', marginTop: 20, marginBottom: 8 },
  preview: { borderWidth: 1, borderColor: edge, borderRadius: 16, flexDirection: 'row', alignItems: 'center', padding: 12, gap: 11 },
  previewPoints: { marginTop: 4, color: red, fontWeight: '700', fontSize: 13 },
  save: { backgroundColor: red, minHeight: 50, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', borderRadius: 14, gap: 10, marginTop: 18 },
});
