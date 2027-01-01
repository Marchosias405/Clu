import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View,
} from 'react-native';
import ModerationRegion from '../../components/ModerationRegion';
import {
  ModerationButton as Button, ModerationFrame, ModerationGate, moderationStyles as styles, triageLabel,
} from '../../components/ModerationShell';
import { useAuth } from '../../context/AuthContext';
import {
  approvalDeadline, campusYear, catalogAction, fetching, semesterDates, hasGaps, PAGE_SIZE, PREVIEW_KINDS, previewCatalog, SEASONS, semesterIssue,
} from '../../lib/adminCatalog';
import type {
  CatalogAction, CatalogDashboard, CatalogJob, CatalogTerm, Offering, PreviewKind, PreviewRow, Semester, University,
} from '../../lib/adminCatalog';
import { moderationAccessLost, moderationCode } from '../../lib/moderation';

export default function CourseCatalogScreen() {
  const { user } = useAuth();
  if (!user) return null;
  return <ModerationFrame title="Course catalog">
    <ModerationGate key={user.id} userId={user.id} adminOnly>
      {invalidate => <Catalog userId={user.id} invalidate={invalidate} />}
    </ModerationGate>
  </ModerationFrame>;
}

type Access = { userId: string; invalidate(): void };
type Actions = { busy: boolean; run(action: CatalogAction): void };
type LoadPreview = (job: CatalogJob, kind: PreviewKind, offset: number) => Promise<PreviewRow[]>;
const timestamp = (value: string | number) => new Date(value).toLocaleString(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const day = (value: string) => new Date(value).toLocaleDateString(undefined, {
  month: 'short', day: 'numeric', timeZone: 'UTC',
});
const jobLabels = {
  queued: 'Queued', running: 'Fetching courses', ready: 'Ready for review',
  failed: 'Fetch failed', approved: 'Approved', discarded: 'Discarded',
};

function Catalog({ userId, invalidate }: Access) {
  const scroll = useRef<ScrollView>(null);
  const request = useRef({ gate: 0, ticket: 0, saving: false });
  const [data, setData] = useState<(CatalogDashboard & { requestedAt: number; receivedAt: number }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pollFailures, setPollFailures] = useState(0);
  const [formError, setFormError] = useState('');
  const [selected, setSelected] = useState('');
  const [page, setPage] = useState('list');
  const [past, setPast] = useState(false);
  const top = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const open = useCallback((next: string) => {
    if (!request.current.saving) ++request.current.ticket;
    setPage(next); top();
  }, [top]);

  const run = useCallback(async (action: CatalogAction, poll = false) => {
    // An explicit action supersedes a poll. Never replay a write on timeout.
    const state = request.current;
    if (state.saving) return;
    const gate = state.gate;
    const ticket = ++state.ticket;
    if (!poll) { state.saving = true; setBusy(true); setFormError(''); }
    try {
      const requestedAt = performance.now();
      const next = await catalogAction(userId, action);
      if (ticket !== state.ticket) return;
      setData({ ...next, requestedAt, receivedAt: performance.now() });
      setError('');
      setPollFailures(0);
      if (action.type !== 'dashboard' && action.type !== 'set_refresh') open('list');
    } catch (cause) {
      // Page navigation retires old data but cannot cancel an access denial
      // from this gate. Ignore results from an account or gate that closed.
      if (gate !== state.gate) return;
      if (moderationAccessLost(cause)) { invalidate(); return; }
      if (ticket !== state.ticket) return;
      const code = moderationCode(cause);
      if (poll && !['CC_MOD_RESPONSE', '22023', '40001'].includes(code)) {
        setPollFailures(count => count + 1);
        return;
      }
      if (code === '22023' && (action.type === 'add_term' || action.type === 'edit_term')) {
        setFormError('Check for a duplicate semester or overlapping months. Reload if another admin made changes.');
        return;
      }
      setError(code === '40001' ? 'The catalog changed. Reload before trying again.'
        : code === '22023' ? 'Check the semester dates and fetch status, then try again.'
        : action.type === 'dashboard' ? 'Couldn’t load the catalog. Check your connection.'
        : 'Couldn’t confirm the change. Reload to check whether it was saved.');
      top();
    } finally {
      if (!poll && ticket === state.ticket) { state.saving = false; setBusy(false); }
    }
  }, [userId, invalidate, open, top]);

  const loadPreview = useCallback<LoadPreview>(async (job, kind, offset) => {
    const state = request.current;
    const gate = state.gate;
    try {
      return await previewCatalog(userId, job, kind, offset);
    } catch (cause) {
      // A navigation can retire the page without retiring the admin session.
      if (gate === state.gate && moderationAccessLost(cause)) invalidate();
      throw cause;
    }
  }, [userId, invalidate]);

  useEffect(() => {
    const state = request.current;
    void run({ type: 'dashboard' });
    return () => { ++state.gate; ++state.ticket; state.saving = false; };
  }, [run]);
  const waiting = page === 'list' && !error && data?.terms.some(t => fetching(t.job));
  useEffect(() => {
    if (!waiting || busy) return;
    const timer = setTimeout(() => { void run({ type: 'dashboard' }, true); }, 10000);
    return () => clearTimeout(timer);
  }, [waiting, busy, data, run, pollFailures]);

  const reload = () => { open('list'); void run({ type: 'dashboard' }); };
  if (error || !data) return <View style={styles.center}>
    {error ? <>
      <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>
      <Button title="Reload catalog" disabled={busy} onPress={reload} />
    </> : <ActivityIndicator color="#9B1C31" accessibilityLabel="Loading course catalog" />}
  </View>;

  const school = data.universities.find(s => s.code === selected) ?? data.universities[0];
  if (!school) return <View style={styles.center}>
    <Text style={styles.body}>No university sources are configured.</Text>
    <Button title="Reload catalog" disabled={busy} onPress={reload} />
  </View>;
  const terms = data.terms.filter(t => t.university === school.code);
  const review = terms.find(t => t.job?.id === page && t.job.status === 'ready' && t.status !== 'past');
  const active = terms.filter(t => t.status !== 'past').sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  const history = terms.filter(t => t.status === 'past').sort((a, b) => b.starts_on.localeCompare(a.starts_on));
  const editing = terms.find(t => t.editable_id && page === 'edit-' + t.editable_id);
  const adding = page === 'add' || !!editing;

  return <View style={{ flex: 1 }}>
    <ScrollView ref={scroll} nativeID="clu-mod-scroll-catalog" contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      {review?.job ? <Review key={review.job.id} term={review} job={review.job} loadPreview={loadPreview}
        serverNow={data.server_now} requestedAt={data.requestedAt} receivedAt={data.receivedAt}
        busy={busy} run={run} close={reload} top={top} /> : <>
        <ModerationRegion area="context">
          <Text style={local.eyebrow}>UNIVERSITY</Text>
          {data.universities.length === 1 ? <Text style={styles.subheading}>{school.name}</Text>
            : data.universities.map(s => <Button key={s.code} title={s.name} disabled={busy}
              primary={school.code === s.code} onPress={() => { setSelected(s.code); setPast(false); setFormError(''); }} />)}
          <Text style={styles.small}>Semesters start and end on {school.timezone.split('/').pop()?.replace(/_/g, ' ')} time.</Text>
          {adding ? <Text style={styles.body}>Choose the months to fetch. Save the semester, then fetch and review courses before publishing.</Text> : <>
            <Button title="Add semester" primary disabled={busy} onPress={() => open('add')} />
            <Text style={styles.small} accessibilityLiveRegion="polite">
              {data.last_worker_at ? 'Last worker check · ' + timestamp(data.last_worker_at) : 'No worker check-in yet.'}
            </Text>
            {pollFailures > 0 && <Text style={styles.error} accessibilityLiveRegion="polite">
              Couldn’t refresh status. Showing the last update and retrying automatically.
            </Text>}
            <Button title={busy ? 'Updating…' : 'Refresh status'} disabled={busy} onPress={reload} />
          </>}
        </ModerationRegion>
        {adding ? <SemesterForm key={school.code + page} original={editing} school={school} terms={terms}
          serverNow={data.server_now} receivedAt={data.receivedAt} run={run} busy={busy} close={reload} error={formError} />
          : <ModerationRegion area="records">
            <Text accessibilityRole="header" style={styles.heading}>Semesters</Text>
            {!active.length && <Text style={styles.body}>Add a current or upcoming semester to fetch courses.</Text>}
            {active.map(term => <SemesterCard key={term.university + term.code + term.job?.id + term.job?.status}
              term={term} run={run} busy={busy} open={open} />)}
            {!!history.length && <Button title={(past ? 'Hide' : 'Show') + ' past semesters (' + history.length + ')'}
              onPress={() => setPast(value => !value)} />}
            {past && history.map(term => <SemesterCard key={term.code} term={term} run={run} busy={busy} open={open} />)}
          </ModerationRegion>}
      </>}
    </ScrollView>
  </View>;
}

function Weekly({ label, value, disabled, change, detail }: {
  label: string; value: boolean; disabled: boolean; change(value: boolean): void; detail?: string;
}) {
  return <View style={local.between}>
    <View style={local.flex}>
      <Text style={local.label}>Weekly refresh</Text>
      <Text style={styles.small}>{detail || 'Queue a fetch each week for review. Publishing still needs approval.'}</Text>
    </View>
    <Switch accessibilityLabel={label} disabled={disabled} value={value} onValueChange={change}
      trackColor={{ true: '#9B1C31', false: '#D7CFCE' }} thumbColor="#FFFFFF"
      {...(Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } : {})} />
  </View>;
}

function SemesterCard({ term, busy, run, open }: Actions & { term: CatalogTerm; open(id: string): void }) {
  const [discard, setDiscard] = useState(false);
  const job = term.job;
  const ready = job?.status === 'ready';
  const past = term.status === 'past';
  const pending = fetching(job);
  const source = term.university.toUpperCase();
  return <View testID={'catalog-term-' + term.university + '-' + term.code} style={[styles.card, local.paper]}>
    <View style={local.between}>
      <Text accessibilityRole="header" style={styles.subheading}>{term.display_name}</Text>
      <Text style={[local.badge, term.status === 'current' && local.current]}>{triageLabel(term.status)}</Text>
    </View>
    <Text style={styles.body}>{day(term.starts_on)} – {day(term.ends_on)} · {term.offering_count.toLocaleString()} {term.offering_count === 1 ? 'offering' : 'offerings'}</Text>
    {!past && term.editable_id && !pending && !ready && !term.offering_count && <Button title="Edit semester" disabled={busy || discard}
      onPress={() => open('edit-' + term.editable_id)} />}
    {!past && <Weekly label={'Weekly refresh for ' + term.display_name} value={term.refresh_enabled} disabled={busy || discard}
      change={enabled => run({ type: 'set_refresh', term, enabled })}
      detail={term.refresh_enabled && term.next_refresh_at ? 'Next fetch due ' + timestamp(term.next_refresh_at) : undefined} />}
    {job && <View style={local.summary}>
      <View style={local.line}>
        {job.status === 'running' && <ActivityIndicator color="#9B1C31" />}
        <Text accessibilityLiveRegion="polite" style={job.status === 'failed' ? styles.error : local.label}>{jobLabels[job.status]}</Text>
      </View>
      <Text style={styles.small}>{job.origin === 'manual' ? 'Manual' : 'Weekly'} · {timestamp(job.finished_at ?? job.created_at)}</Text>
      {!past && pending && <Text style={styles.small}>{job.status === 'queued'
        ? 'Waiting for the next worker run. Refresh status only checks progress. You can leave this screen.'
        : 'Reading course details from ' + source + '. You can leave this screen and return to review the results.'}</Text>}
      {!past && job.status === 'failed' && <Text style={styles.small}>{term.status === 'upcoming' && !term.offering_count
        ? 'No courses were added. ' + source + ' may list courses before it posts degree levels, units and locations. Check the worker log before retrying.'
        : 'The catalog is unchanged. Check the worker and retry the fetch.'}</Text>}
      {(ready || job.status === 'approved') && <Text style={styles.small}>{job.counts.added} added · {job.counts.changed} changed · {job.counts.missing} missing · {job.counts.unchanged} unchanged</Text>}
      {hasGaps(job) && <Text style={styles.error}>{job.source_errors} source errors · {job.quarantined} quarantined</Text>}
    </View>}
    {!past && (discard ? <View style={styles.notice}>
      <Text style={styles.value}>Discard the fetch for {term.display_name}? The live catalog stays the same.</Text>
      <View style={styles.row}>
        <Button title="Confirm discard" primary disabled={busy} onPress={() => run({ type: 'discard', term })} />
        <Button title="Cancel" disabled={busy} onPress={() => setDiscard(false)} />
      </View>
    </View> : <View style={styles.row}>
      {ready && <Button title="Review changes" primary disabled={busy} onPress={() => open(job.id)} />}
      {!pending && !ready && <Button primary title={job?.status === 'failed' ? 'Retry fetch' : 'Fetch from ' + source}
        disabled={busy} onPress={() => run({ type: 'fetch', term })} />}
      {(pending || ready) && <Button title="Discard" disabled={busy} onPress={() => setDiscard(true)} />}
    </View>)}
  </View>;
}

const months = { spring: 'January – April', summer: 'May – August', fall: 'September – December' };

function SemesterForm({ school, terms, busy, run, close, error, original, serverNow, receivedAt }: Actions & {
  school: University; terms: CatalogTerm[]; close(): void; error: string; original?: CatalogTerm;
  serverNow?: string; receivedAt: number;
}) {
  // Polling pauses while editing. Advance the dashboard sample without using the phone's wall clock.
  const currentTime = () => serverNow
    ? new Date(Date.parse(serverNow) + Math.max(0, performance.now() - receivedAt))
    : undefined;
  const now = currentTime();
  const thisYear = campusYear(school, now?.toISOString());
  const [, recheck] = useState(0);
  const [year, setYear] = useState(original?.year ?? thisYear);
  const [season, setSeason] = useState<Semester['season']>(original?.season ?? 'spring');
  const [weekly, setWeekly] = useState(original?.refresh_enabled ?? false);
  const semester = { university: school.code, year, season, ...semesterDates(school.code, year, season), refresh_enabled: weekly };
  const otherTerms = terms.filter(t => t !== original);
  const issue = semesterIssue(semester, school, otherTerms, now);
  function save() {
    // A tap can be the first event after campus midnight.
    if (semesterIssue(semester, school, otherTerms, currentTime())) {
      recheck(value => value + 1);
      return;
    }
    run(original ? { type: 'edit_term', semester, original } : { type: 'add_term', semester });
  }
  const unchanged = original && original.season === season && original.year === year &&
    original.starts_on === semester.starts_on && original.ends_on === semester.ends_on && original.refresh_enabled === weekly;
  return <ModerationRegion area="panel">
    <Text accessibilityRole="header" style={styles.heading}>{original ? 'Edit ' + original.display_name : 'New semester'}</Text>
    <View style={local.between}>
      <Button title="Earlier year" disabled={busy || year <= thisYear} onPress={() => setYear(year - 1)} />
      <Text style={styles.heading}>{year}</Text>
      <Button title="Later year" disabled={busy || year >= 2200} onPress={() => setYear(year + 1)} />
    </View>
    {SEASONS.map(s => <Button key={s} title={triageLabel(s) + '   ' + months[s]}
      primary={s === season} disabled={busy} onPress={() => setSeason(s)} />)}
    <Text style={styles.body}>{triageLabel(season)} {year}   {day(semester.starts_on)} – {day(semester.ends_on)}</Text>
    <Weekly label="Weekly refresh for new semester" value={weekly} disabled={busy} change={setWeekly} />
    {!!(issue || error) && <Text style={styles.error} accessibilityLiveRegion="polite">{issue || error}</Text>}
    <View style={styles.row}>
      <Button title="Save semester" primary disabled={busy || !!issue || !!unchanged} onPress={save} />
      <Button title="Cancel" disabled={busy} onPress={close} />
    </View>
  </ModerationRegion>;
}

function Review({ loadPreview, serverNow, requestedAt, receivedAt, term, job, run, busy, close, top }: Actions & {
  loadPreview: LoadPreview; serverNow?: string; requestedAt: number; receivedAt: number;
  term: CatalogTerm; job: CatalogJob; close(): void; top(): void;
}) {
  const [{ kind, offset }, setPage] = useState({ kind: PREVIEW_KINDS.find(k => job.counts[k] > 0), offset: 0 });
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  // The server sampled its clock somewhere between request and receipt.
  // Stop offering approval at the earliest possible cutoff, but don't
  // claim expiry until the latest one. The database still has final say.
  const deadline = approvalDeadline(term, job, serverNow);
  const earliest = deadline ? requestedAt + deadline.remaining : null;
  const latest = deadline ? receivedAt + deadline.remaining : null;
  const [checkedAt, setCheckedAt] = useState(() => performance.now());
  const expired = latest !== null && checkedAt >= latest;
  const uncertain = !expired && earliest !== null && checkedAt >= earliest;
  const nextCheck = expired ? null : uncertain ? latest : earliest;
  const gaps = hasGaps(job);
  const total = kind ? job.counts[kind] : 0;
  useEffect(() => {
    if (nextCheck === null) return;
    const timer = setTimeout(() => setCheckedAt(performance.now()), Math.max(0, nextCheck - performance.now()));
    return () => clearTimeout(timer);
  }, [checkedAt, nextCheck]);

  function canApproveNow() {
    // A tap can arrive before a delayed timer runs after the app resumes.
    const now = performance.now();
    if (earliest === null || now < earliest) return true;
    setCheckedAt(now);
    return false;
  }

  useEffect(() => {
    if (!kind) return;
    let active = true;
    void loadPreview(job, kind, offset).then(result => {
      if (active) setRows(result);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [loadPreview, job, kind, offset, attempt]);

  function choose(next: PreviewKind, start = 0) {
    setConfirm(false); setAcknowledged(false);
    setFailed(false); setRows(null);
    setPage({ kind: next, offset: start }); setAttempt(n => n + 1);
    top();
  }
  const pager = kind && rows && total > PAGE_SIZE && <View style={styles.row}>
    {offset > 0 && <Button title="Previous" disabled={busy} onPress={() => choose(kind, offset - PAGE_SIZE)} />}
    {offset + PAGE_SIZE < total && <Button title="Next" disabled={busy} onPress={() => choose(kind, offset + PAGE_SIZE)} />}
  </View>;
  return <>
    <ModerationRegion area="context">
      <Button title="All semesters" disabled={busy} onPress={close} />
      <Text accessibilityRole="header" style={styles.heading}>{term.display_name}</Text>
      <Text style={styles.small}>{term.university.toUpperCase()} · {job.counts.unchanged} unchanged</Text>
      {PREVIEW_KINDS.map(k =>
        <Pressable key={k} accessibilityRole="button" accessibilityLabel={triageLabel(k) + ' offerings, ' + job.counts[k]}
          accessibilityState={{ selected: k === kind, disabled: busy || !job.counts[k] }}
          disabled={busy || !job.counts[k]} style={[styles.button, local.between, k === kind && styles.selected]}
          onPress={() => choose(k)}>
          <Text style={styles.buttonText}>{triageLabel(k)}</Text>
          <Text style={local.label}>{job.counts[k].toLocaleString()}</Text>
        </Pressable>)}
      <Text style={styles.small}>Missing offerings stay in the catalog.</Text>
      {gaps && <View style={styles.notice}>
        <Text style={local.label}>Incomplete fetch</Text>
        <Text style={styles.error}>{job.source_errors} source errors · {job.quarantined} quarantined</Text>
        <Text style={styles.small}>Only validated offerings will be published.</Text>
      </View>}
      {expired ? <Text style={styles.error} accessibilityLiveRegion="polite">
        {deadline?.expires === deadline?.termEnds
          ? 'This semester has ended. Return to All semesters.'
          : 'This preview expired. Return to All semesters and fetch again.'}
      </Text>
        : uncertain ? <View style={styles.notice}>
          <Text style={styles.body} accessibilityLiveRegion="polite">
            The approval deadline may have passed. Refresh the catalog and reopen the review to check.
          </Text>
          <Button title="Refresh catalog" disabled={busy} onPress={close} />
        </View> : confirm ? <View style={local.summary}>
          <Text style={local.label}>Publish to {term.display_name}?</Text>
          <Text style={styles.body}>Apply the entire fetch, including {job.counts.added} additions and {job.counts.changed} changes.</Text>
          {gaps && <Pressable accessibilityRole="checkbox" accessibilityLabel="I accept the gaps in this fetch"
            accessibilityState={{ checked: acknowledged, disabled: busy }}
            disabled={busy} style={local.check} onPress={() => setAcknowledged(value => !value)}>
            <Text style={styles.buttonText}>{acknowledged ? '☑' : '☐'} I accept the gaps in this fetch</Text>
          </Pressable>}
          <Button title="Confirm approval" primary disabled={busy || (gaps && !acknowledged)}
            onPress={() => { if (canApproveNow()) run({ type: 'approve', term, acknowledgeGaps: acknowledged }); }} />
          <Button title="Keep reviewing" disabled={busy} onPress={() => { setConfirm(false); setAcknowledged(false); }} />
        </View> : <>
          <Text style={styles.small}>{deadline ? 'Approve by ' + timestamp(deadline.expires)
            : 'The server checks the review deadline when you approve.'}</Text>
          <Button title="Approve changes" primary disabled={busy || (!!kind && !rows)}
            onPress={() => { if (canApproveNow()) setConfirm(true); }} />
        </>}
    </ModerationRegion>
    <ModerationRegion area="panel">
      <View style={local.between}>
        <Text accessibilityRole="header" style={styles.subheading}>{kind ? triageLabel(kind) + ' offerings' : 'Preview'}</Text>
        {rows && <Text style={styles.small}>{offset + 1}–{offset + rows.length} of {total}</Text>}
      </View>
      {!kind ? <Text style={styles.body}>No additions, changes or missing offerings in this fetch.</Text>
        : failed ? <View style={styles.notice}>
          <Text accessibilityLiveRegion="polite" style={styles.error}>Couldn’t load this preview. Retry or return to All semesters to check the latest status.</Text>
          <Button title="Retry preview" onPress={() => choose(kind, offset)} />
        </View> : !rows ? <ActivityIndicator color="#9B1C31" accessibilityLabel="Loading preview" />
          : <>
            {pager}
            {rows.map(row => <View key={row.code + ':' + row.campus_slug} style={local.offering}>
              <View style={local.between}>
                <Text style={local.label}>{row.code}</Text>
                <Text style={local.badge}>{row.campus_slug ? triageLabel(row.campus_slug) : 'Online'}</Text>
              </View>
              <View style={styles.row}>
                {row.before && <Details label={row.after ? 'Before' : 'Retained'} item={row.before} />}
                {row.after && <Details label={row.before ? 'After' : 'New'} item={row.after} />}
              </View>
            </View>)}
            {pager}
            {rows.length > 3 && <Button title="Back to summary" onPress={top} />}
          </>}
    </ModerationRegion>
  </>;
}

function Details({ label, item }: { label: string; item: Offering }) {
  return <View style={local.details}>
    <Text style={local.eyebrow}>{label.toUpperCase()}</Text>
    <Text style={styles.value}>{item.title}</Text>
    <Text style={styles.small}>{item.units === null ? 'Units unknown' : item.units + ' units'} · {item.delivery_mode?.replace(/_/g, ' ') || 'Mode unknown'} · {item.status}</Text>
    <Text style={styles.small}>{item.section_codes.length ? 'Sections · ' + item.section_codes.join(', ') : 'No sections listed'}</Text>
  </View>;
}

const local = StyleSheet.create({
  paper: { backgroundColor: '#FFFFFF' },
  eyebrow: { color: '#9B1C31', fontSize: 12, fontWeight: '800', letterSpacing: 1.1 },
  label: { color: '#2B2525', fontSize: 16, lineHeight: 22, fontWeight: '700' },
  badge: { color: '#654B50', backgroundColor: '#F6EFF0', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5,
    fontSize: 14, fontWeight: '700', overflow: 'hidden' },
  current: { backgroundColor: '#E3F4EA', color: '#1F664C' },
  flex: { flex: 1, gap: 3 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  between: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  summary: { backgroundColor: '#F8F6F5', padding: 14, borderRadius: 14, gap: 8 },
  check: { justifyContent: 'center', minHeight: 48, paddingVertical: 6 },
  offering: { borderTopWidth: 1, borderColor: '#E6DCDC', paddingTop: 16, gap: 10 },
  details: { flexGrow: 1, flexBasis: 208, gap: 4 },
});
