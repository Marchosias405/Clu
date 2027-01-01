import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MotionPressable as Pressable } from '@/components/motion';
import RequestExpiry from '../../components/RequestExpiry';
import RequestLandscape from '../../components/RequestLandscape';
import RequestMascot from '../../components/RequestMascot';
import ScreenHeader from '../../components/ScreenHeader';
import { useAuth } from '../../context/AuthContext';
import { useRequests } from '../../context/RequestsContext';
import { campusEndOfDay, campusPickerDay } from '../../lib/campusTime';
import {
  clearRequestDraft, draftNeedsDeadlineConfirmation, emptyRequestForm, formFromRequest,
  readRequestDraft, requestDraftKey, saveRequestDraft, type RequestFormValues, type RequestType,
} from '../../lib/requestFormDraft';
import { loadRequest, requestError } from '../../lib/requests';
import { serverNow } from '../../lib/serverClock';
import type { CampusRequest } from '../../types';

const red = '#9B1C31';
const ink = '#2B2525';
const muted = '#6A5E5E';
const line = '#EBDDDC';
const kinds = {
  Delivery: { label: 'Delivery', icon: 'cube-outline', category: 'DELIVERY' },
  'Event Help': { label: 'Event help', icon: 'storefront-outline', category: 'EVENT HELP' },
  'Study Help': { label: 'Study help', icon: 'book-outline', category: 'STUDY HELP' },
  Other: { label: 'Other', icon: 'shapes-outline', category: 'OTHER' },
  Pickup: { label: 'Delivery', icon: 'cube-outline', category: 'PICKUP' },
} as const;
const choices: RequestType[] = ['Delivery', 'Event Help', 'Study Help', 'Other'];
type Problem = { field?: keyof RequestFormValues; message: string };
const maxInt = 2147483647;

function wholeNumber(text: string) {
  const value = Number(text);
  return /^\d+$/.test(text.trim()) && value >= 1 && value <= maxInt ? value : 0;
}

function checkTask(f: RequestFormValues, route: boolean): Problem | undefined {
  const validPlace = (place: string) => place.trim().length > 0 && place.trim().length <= 240;
  if (!f.requestTitle.trim() || f.requestTitle.trim().length > 120) {
    return { field: 'requestTitle', message: 'Enter a title of 1–120 characters.' };
  }
  if (route && !validPlace(f.pickupLocation)) return { field: 'pickupLocation', message: 'Enter a pickup location of 1–240 characters.' };
  if (route && !validPlace(f.dropoffLocation)) return { field: 'dropoffLocation', message: 'Enter a destination of 1–240 characters.' };
  if (!route && !validPlace(f.roomLocation)) return { field: 'roomLocation', message: 'Enter a location of 1–240 characters.' };
  if (f.description.trim().length < 10 || f.description.trim().length > 4000) {
    return { field: 'description', message: 'Description must contain 10–4000 characters.' };
  }
}

function expiryLabel(value: string) {
  if (!value) return 'Choose date';
  const date = campusPickerDay(Date.parse(value));
  const currentYear = campusPickerDay(serverNow()).getFullYear();
  return date.toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: date.getFullYear() === currentYear ? undefined : 'numeric',
  });
}

export default function CreateRequestScreen() {
  const { user } = useAuth();
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const editId = typeof edit === 'string' ? edit : undefined;
  if (!user) return null;
  return <RequestForm key={requestDraftKey(user.id, editId)} userId={user.id} editId={editId} />;
}

function RequestForm({ userId, editId }: { userId: string; editId?: string }) {
  const { fontScale, width } = useWindowDimensions();
  const stacked = width < 340 || fontScale > 1.25;
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { addRequest } = useRequests();
  const navigation = useNavigation();
  const storageKey = Platform.OS === 'android' ? requestDraftKey(userId, editId) : null;
  const [editReady, setEditReady] = useState(false);
  const [editRetry, setEditRetry] = useState(0);
  const [editLoadError, setEditLoadError] = useState('');
  const [form, setForm] = useState(emptyRequestForm);
  const [needsDeadlineConfirmation, setNeedsDeadlineConfirmation] = useState(false);
  const [storageWarning, setStorageWarning] = useState(false);
  const [step, setStep] = useState<'task' | 'people'>('task');
  const [menu, setMenu] = useState<'type' | 'date' | null>(null);
  const [problem, setProblem] = useState<Problem>();
  const [submission, setSubmission] = useState<'idle' | 'submitting' | 'success'>('idle');
  const original = useRef<CampusRequest | null>(null);
  const baseline = useRef('');
  const lastForm = useRef(emptyRequestForm);
  const leaving = useRef(false);
  const mounted = useRef(true);
  const submitLock = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busy = submission !== 'idle';
  const task = step === 'task';
  const kind = kinds[form.selectedRequestType];
  const route = kind.category === 'DELIVERY' || kind.category === 'PICKUP';
  const count = wholeNumber(form.peopleNeeded);
  const points = wholeNumber(form.pointsOffered);
  const total = count * points;
  const dateLabel = needsDeadlineConfirmation ? 'Choose date' : expiryLabel(form.deadlineAt);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setEditReady(false);
    setEditLoadError('');
    async function openForm() {
      let initial = emptyRequestForm;
      if (editId) {
        const row = await loadRequest(editId);
        if (!active) return;
        if (!row || row.ownerId !== userId || row.status !== 'open') throw new Error('This request is no longer editable.');
        initial = formFromRequest(row);
        original.current = row;
      }
      baseline.current = JSON.stringify(initial);
      const restored = storageKey ? await readRequestDraft(storageKey, baseline.current, original.current).catch(() => {
        if (active) setStorageWarning(true);
        return null;
      }) : null;
      if (!active) return;
      setNeedsDeadlineConfirmation(!!restored && draftNeedsDeadlineConfirmation(restored, initial));
      let values = restored ?? initial;
      if (!editId && !values.deadlineAt) {
        const tomorrow = campusPickerDay(serverNow());
        tomorrow.setDate(tomorrow.getDate() + 1);
        values = { ...values, deadlineAt: campusEndOfDay(tomorrow).toISOString() };
      }
      lastForm.current = values;
      setForm(lastForm.current);
      setEditReady(true);
    }
    void openForm().catch(error => { if (active) setEditLoadError(requestError(error)); });
    return () => { active = false; };
  }, [editId, userId, storageKey, editRetry]);

  useEffect(() => {
    if (!storageKey || !editReady || leaving.current || lastForm.current === form) return;
    lastForm.current = form;
    const saved = JSON.stringify(form) === baseline.current
      ? clearRequestDraft(storageKey)
      : saveRequestDraft(storageKey, baseline.current, form);
    void saved.catch(() => { if (mounted.current) setStorageWarning(true); });
  }, [editReady, storageKey, form]);

  const discardDraft = useCallback(() => {
    leaving.current = true;
    if (storageKey) void clearRequestDraft(storageKey).catch(() => undefined);
  }, [storageKey]);

  function change(field: keyof RequestFormValues, value: string) {
    if (submitLock.current) return;
    setMenu(null);
    setProblem(undefined);
    if (field === 'deadlineAt') setNeedsDeadlineConfirmation(false);
    setForm(current => ({ ...current, [field]: value }));
  }

  const backOneStep = useCallback(() => {
    if (submitLock.current) return true;
    if (menu) {
      setMenu(null);
      return true;
    }
    if (step === 'task') return false;
    Keyboard.dismiss();
    setProblem(undefined);
    setStep('task');
    scroll.current?.scrollTo({ y: 0, animated: false });
    return true;
  }, [menu, step]);

  // Consume the hardware press before the native stack pops this screen.
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', backOneStep);
    return () => back.remove();
  }, [backOneStep]));

  useEffect(() => navigation.addListener('beforeRemove', event => {
    if (event.data.action.type === 'GO_BACK' || event.data.action.type === 'POP') {
      if (backOneStep()) return event.preventDefault();
      discardDraft();
    } else if (event.data.action.type === 'POP_TO_TOP') discardDraft();
  }), [navigation, backOneStep, discardDraft]);

  function goBack() {
    if (backOneStep()) return;
    if (router.canGoBack()) return router.back();
    discardDraft();
    router.replace(editId && editReady ? { pathname: '/requests/[id]', params: { id: editId } } : '/(tabs)/requests');
  }

  function goTo(next: 'task' | 'people') {
    if (submitLock.current) return;
    Keyboard.dismiss();
    setMenu(null);
    const error = next === 'people' ? checkTask(form, route) : undefined;
    setProblem(error);
    if (error) return;
    setStep(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  async function submit() {
    if (submitLock.current || !editReady || leaving.current || task) return;
    Keyboard.dismiss();
    setMenu(null);
    if (!count) return setProblem({ field: 'peopleNeeded', message: 'Enter at least one person using whole numbers.' });
    if (!points || total > maxInt) {
      return setProblem({ field: 'pointsOffered', message: 'Enter whole points per person for a total of 1–2,147,483,647.' });
    }
    if (needsDeadlineConfirmation) {
      return setProblem({ field: 'deadlineAt', message: 'Choose an expiry date in Vancouver to continue.' });
    }
    if (!form.deadlineAt || Date.parse(form.deadlineAt) <= serverNow()) {
      return setProblem({ field: 'deadlineAt', message: 'Choose a date that hasn’t passed.' });
    }

    submitLock.current = true;
    setSubmission('submitting');
    setProblem(undefined);
    try {
      const location = route ? form.pickupLocation.trim() : form.roomLocation.trim();
      const id = await addRequest({
        ownerId: userId, category: kind.category, title: form.requestTitle.trim(),
        description: form.description.trim(), location,
        roomLocation: kind.category === 'PICKUP' ? original.current?.roomLocation || location : location,
        ...(route ? { pickupLocation: location, dropoffLocation: form.dropoffLocation.trim() } : {}),
        deadlineAt: form.deadlineAt, timeLabel: dateLabel, points, peopleNeeded: count,
        itemSize: original.current?.itemSize, isUrgent: original.current?.isUrgent, status: 'open',
      }, editId);
      leaving.current = true;
      if (storageKey) {
        const submitted = mounted.current ? undefined : { baseline: baseline.current, values: form };
        await clearRequestDraft(storageKey, submitted).catch(() => { if (mounted.current) setStorageWarning(true); });
      }
      if (!mounted.current) return;
      setSubmission('success');
      timer.current = setTimeout(() => router.replace({ pathname: '/requests/[id]', params: { id } }), 500);
    } catch (error) {
      if (!mounted.current) return;
      submitLock.current = false;
      setSubmission('idle');
      const funds = error && typeof error === 'object' && 'code' in error && error.code === 'P0002';
      setProblem({ field: funds ? 'pointsOffered' : undefined, message: requestError(error) });
    }
  }

  function input(field: keyof RequestFormValues, label: string, placeholder: string, numeric = false) {
    const multiline = field === 'description';
    const invalid = problem?.field === field;
    return (
      <TextInput
        accessibilityLabel={label} accessibilityHint={invalid ? problem.message : undefined}
        value={form[field]} onChangeText={text => change(field, text)} onFocus={() => setMenu(null)}
        placeholder={placeholder} placeholderTextColor="#786969" selectionColor={red} editable={!busy}
        multiline={multiline} keyboardType={numeric ? 'number-pad' : 'default'} inputMode={numeric ? 'numeric' : 'text'}
        style={[s.input, field.endsWith('Location') && !stacked && s.flex, multiline && s.description, numeric && s.number]}
      />
    );
  }

  function typeOption(type: RequestType) {
    const option = kinds[type];
    const selected = form.selectedRequestType === type;
    return (
      <Pressable key={type} accessibilityRole="radio" accessibilityState={{ checked: selected }}
        aria-checked={selected} onPress={() => change('selectedRequestType', type)}
        style={[s.option, selected && s.selected]}>
        <Ionicons name={option.icon} size={18} color={red} />
        <Text style={s.value}>{option.label}</Text>
        {selected && <Ionicons name="checkmark" size={19} color={red} />}
      </Pressable>
    );
  }

  function tab(id: 'task' | 'people', title: string) {
    const active = step === id;
    return (
      <Pressable accessibilityRole="tab" accessibilityState={{ selected: active }} disabled={busy}
        style={[s.tab, active && s.activeTab]} onPress={() => goTo(id)}>
        <Text style={[s.tabText, active && s.activeText]}>{title}</Text>
      </Pressable>
    );
  }

  function adjust(increase: boolean) {
    const disabled = busy || (increase ? count === maxInt : count <= 1);
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={increase ? 'Increase people' : 'Decrease people'}
        disabled={disabled} style={s.adjust} onPress={() => change('peopleNeeded', String(count + (increase ? 1 : -1)))}>
        <Ionicons name={increase ? 'add' : 'remove'} size={19} color={disabled ? '#BCAAAB' : red} />
      </Pressable>
    );
  }

  const taskFields = (
    <View style={s.fields}>
      <View>
        <Text style={s.label}>Request type</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Request type, ${kind.label}`}
          accessibilityState={{ expanded: menu === 'type', disabled: !!editId }} aria-expanded={menu === 'type'}
          disabled={!!editId} style={[s.box, s.selector, menu === 'type' && s.highlight]}
          onPress={() => { Keyboard.dismiss(); setMenu(menu === 'type' ? null : 'type'); }}>
          <Ionicons name={kind.icon} size={18} color={red} />
          <Text style={s.value}>{kind.label}</Text>
          <Ionicons name={editId ? 'lock-closed-outline' : menu === 'type' ? 'chevron-up' : 'chevron-down'} size={16} color={muted} />
        </Pressable>
        {menu === 'type' && !editId && (
          <View accessibilityRole="radiogroup" style={s.options}>{choices.map(typeOption)}</View>
        )}
      </View>
      <View>
        <Text style={s.label}>Title</Text>
        <View style={[s.box, problem?.field === 'requestTitle' && s.highlight]}>
          {input('requestTitle', 'Title', 'What do you need help with?')}
        </View>
      </View>
      {route ? (
        <View style={[s.box, s.route, (problem?.field === 'pickupLocation' || problem?.field === 'dropoffLocation') && s.highlight]}>
          <View style={s.pins} pointerEvents="none">
            <View style={s.start} />
            <View style={s.connector} />
            <Ionicons name="location-outline" size={18} color={red} />
          </View>
          <View style={s.flex}>
            <View style={[s.stop, stacked && s.stacked, s.divider]}>
              <Text style={s.stopLabel}>From</Text>
              {input('pickupLocation', 'From', 'Pickup location')}
            </View>
            <View style={[s.stop, stacked && s.stacked]}>
              <Text style={s.stopLabel}>To</Text>
              {input('dropoffLocation', 'To', 'Drop-off location')}
            </View>
          </View>
        </View>
      ) : (
        <View>
          <Text style={s.label}>Location</Text>
          <View style={[s.box, !stacked && s.place, problem?.field === 'roomLocation' && s.highlight]}>
            {!stacked && <Ionicons name="location-outline" size={18} color={red} />}
            {input('roomLocation', 'Location', 'Building or meeting spot')}
          </View>
        </View>
      )}
      <View>
        <Text style={s.label}>Description</Text>
        <View style={[s.box, problem?.field === 'description' && s.highlight]}>
          {input('description', 'Description', 'Describe the task')}
        </View>
      </View>
    </View>
  );

  const peopleFields = (
    <View style={s.terms}>
      <View style={[s.row, (stacked || form.peopleNeeded.length > 3) && s.stacked]}>
        <Text style={s.term}>People needed</Text>
        <View style={[s.box, s.counter, (stacked || form.peopleNeeded.length > 3) && s.wide, problem?.field === 'peopleNeeded' && s.highlight]}>
          {adjust(false)}
          {input('peopleNeeded', 'People needed', '1', true)}
          {adjust(true)}
        </View>
      </View>
      <View style={[s.row, (stacked || form.pointsOffered.length > 6) && s.stacked]}>
        <Text style={s.term}>Points per person</Text>
        <View style={[s.box, s.counter, (stacked || form.pointsOffered.length > 6) && s.wide, problem?.field === 'pointsOffered' && s.highlight]}>
          {input('pointsOffered', 'Points per person', '0', true)}
          <Text style={s.unit}>pts</Text>
        </View>
      </View>
      <View style={[s.row, stacked && s.stacked]}>
        <Text style={s.term}>Posting expires</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Posting expires, ${dateLabel}, Vancouver time`}
          accessibilityState={{ expanded: menu === 'date' }} aria-expanded={menu === 'date'}
          disabled={busy} style={s.date}
          onPress={() => { Keyboard.dismiss(); setMenu(menu === 'date' ? null : 'date'); }}>
          <Text style={s.dateText}>{dateLabel}</Text>
          <Ionicons name={menu === 'date' ? 'chevron-up' : 'chevron-down'} size={16} color={muted} />
        </Pressable>
      </View>
      {needsDeadlineConfirmation && (
        <Text style={s.caption}>This draft didn’t save a time zone. Choose the expiry date again in Vancouver time.</Text>
      )}
      {menu === 'date' && <RequestExpiry value={form.deadlineAt} needsConfirmation={needsDeadlineConfirmation}
        onSelect={value => change('deadlineAt', value)} />}
      <Text style={s.caption}>Students who see your post can see your SFU verification status. Your email stays private.</Text>
    </View>
  );

  const success = submission === 'success';
  const buttonText = task ? 'Next' : success ? (editId ? 'Changes saved' : 'Request posted')
    : busy ? (editId ? 'Saving…' : 'Posting…') : editId ? 'Save changes' : 'Post request';
  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScreenHeader>
        <View style={s.heading}>
          <Pressable style={s.back} accessibilityRole="button" accessibilityLabel="Back" disabled={busy} onPress={goBack}>
            <Ionicons name="chevron-back" size={23} color="white" />
          </Pressable>
          <Text accessibilityRole="header" style={s.title}>{editId ? 'Edit request' : 'New request'}</Text>
        </View>
      </ScreenHeader>
      <View style={s.sheet}>
        <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 16 }]}>
          {storageWarning && <Text accessibilityRole="alert" style={s.warning}>Device storage is unavailable. Your draft may not be saved.</Text>}
          {!editReady ? editLoadError ? (
            <View>
              <Text accessibilityRole="alert" style={s.warning}>{editLoadError}</Text>
              <Pressable accessibilityRole="button" style={s.primary} onPress={() => setEditRetry(n => n + 1)}>
                <Text style={s.action}>Retry loading request</Text>
              </Pressable>
            </View>
          ) : <Text accessibilityLiveRegion="polite" style={s.loading}>{editId ? 'Loading request…' : 'Opening draft…'}</Text> : (
            <>
              <View accessibilityRole="tablist" style={s.tabs}>
                {tab('task', 'Task')}
                {tab('people', 'People & points')}
              </View>
              {task ? taskFields : peopleFields}
              {problem && (
                <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={s.warning}>{problem.message}</Text>
              )}
              <View style={[s.scene, !task && s.summary]} pointerEvents="none">
                <View style={s.hills}><RequestLandscape /></View>
                <View style={s.mascot}><RequestMascot size={86} /></View>
                {!task && (
                  <View accessibilityLiveRegion="polite" style={s.cost}>
                    <Text style={s.total}>{total > maxInt ? 'Too many points' : `${total} pts`}</Text>
                    <Text style={s.caption}>{count ? `Total for ${count} ${count === 1 ? 'person' : 'people'}` : 'Total'}</Text>
                  </View>
                )}
              </View>
              <View style={s.footer}>
                <Pressable accessibilityRole="button" accessibilityState={{ busy: submission === 'submitting', disabled: busy }}
                  disabled={busy} style={({ pressed }) => [s.primary, (busy || pressed) && s.pressed]}
                  onPress={task ? () => goTo('people') : submit}>
                  <Text accessibilityLiveRegion="polite" style={s.action}>{buttonText}</Text>
                </Pressable>
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: red },
  heading: { width: '100%', maxWidth: 520, marginHorizontal: 'auto', flexDirection: 'row', alignItems: 'center' },
  back: { width: 48, height: 48, marginLeft: -14, alignItems: 'center', justifyContent: 'center' },
  title: { flexShrink: 1, color: 'white', fontWeight: '800', fontSize: 21, letterSpacing: -0.35 },
  sheet: { flex: 1, backgroundColor: 'white', borderTopLeftRadius: 22, borderTopRightRadius: 22, overflow: 'hidden' },
  content: { flexGrow: 1, width: '100%', alignSelf: 'center', maxWidth: 560, paddingHorizontal: 20, paddingTop: 6 },
  tabs: { flexDirection: 'row', marginBottom: 20, borderBottomWidth: 1, borderColor: line },
  tab: { flex: 1, minHeight: 48, paddingVertical: 10, justifyContent: 'center', marginBottom: -1, borderBottomWidth: 2, borderColor: 'transparent' },
  activeTab: { borderColor: red },
  tabText: { fontSize: 14, fontWeight: '700', color: muted, textAlign: 'center' },
  activeText: { color: red },
  fields: { gap: 15 },
  label: { fontSize: 14, fontWeight: '700', color: ink, marginBottom: 7 },
  box: { borderWidth: 1, borderColor: '#DFCFCF', borderRadius: 12, minHeight: 48, justifyContent: 'center' },
  highlight: { borderColor: red },
  selector: { flexDirection: 'row', paddingHorizontal: 13, alignItems: 'center', gap: 10 },
  value: { flex: 1, color: ink, fontSize: 16, fontWeight: '500' },
  options: { borderColor: line, borderWidth: 1, borderRadius: 12, overflow: 'hidden', marginTop: 6 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 13, paddingVertical: 8 },
  selected: { backgroundColor: '#FCF0F0' },
  input: {
    minWidth: 0, minHeight: 46, fontSize: 16, color: ink, paddingVertical: 10, paddingHorizontal: 13,
    ...(Platform.OS === 'web' && { outlineColor: red, outlineOffset: -1, borderRadius: 11 }),
  },
  description: { minHeight: 70, textAlignVertical: 'top' },
  place: { flexDirection: 'row', paddingLeft: 13, alignItems: 'center' },
  route: { flexDirection: 'row', paddingRight: 10 },
  pins: { width: 42, alignItems: 'center', paddingTop: 19, paddingBottom: 14 },
  start: { width: 10, height: 10, borderWidth: 1.5, borderColor: red, borderRadius: 5 },
  connector: { width: 1, flex: 1, marginTop: 3, backgroundColor: '#CC7D86' },
  stop: { minHeight: 49, flexDirection: 'row', alignItems: 'center' },
  divider: { borderBottomWidth: 1, borderColor: line },
  stopLabel: { color: muted, fontSize: 14, minWidth: 37, fontWeight: '500' },
  terms: { marginTop: -1 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 15, borderBottomWidth: 1, borderColor: line },
  stacked: { flexDirection: 'column', alignItems: 'stretch', paddingTop: 10 },
  term: { fontSize: 15, fontWeight: '700', flexShrink: 1, color: ink },
  counter: { flexDirection: 'row', alignItems: 'center', width: 140, minHeight: 48 },
  wide: { width: '100%' },
  adjust: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  number: { flex: 1, textAlign: 'center', fontWeight: '700', paddingHorizontal: 2, fontVariant: ['tabular-nums'] },
  unit: { fontSize: 14, fontWeight: '500', color: muted, paddingRight: 12 },
  date: { minHeight: 48, flexDirection: 'row', flexShrink: 1, alignItems: 'center', gap: 8 },
  dateText: { color: red, flexShrink: 1, fontSize: 15, fontWeight: '700' },
  scene: { minHeight: 101, marginTop: 14, borderRadius: 15, overflow: 'hidden', backgroundColor: '#FFFBF5', justifyContent: 'center' },
  summary: { backgroundColor: '#FCF3E8', marginTop: 22, minHeight: 109 },
  hills: { position: 'absolute', bottom: 0, right: 0, width: 198, height: 106, maxWidth: '85%' },
  mascot: { position: 'absolute', right: 7, bottom: 0 },
  cost: { paddingLeft: 18, paddingVertical: 15, marginRight: 105 },
  total: { fontSize: 27, fontWeight: '600', color: ink, letterSpacing: -0.6, fontVariant: ['tabular-nums'] },
  caption: { marginTop: 6, fontSize: 14, color: '#70443B' },
  footer: { flexGrow: 1, justifyContent: 'flex-end', paddingTop: 14 },
  primary: { minHeight: 50, borderRadius: 14, backgroundColor: red, justifyContent: 'center', alignItems: 'center', padding: 10 },
  pressed: { backgroundColor: '#801528' },
  action: { color: 'white', fontSize: 16, textAlign: 'center', fontWeight: '700' },
  warning: { color: red, fontSize: 15, marginVertical: 12 },
  loading: { color: muted, paddingVertical: 20 },
});
