import { serverNow, subscribeServerClock } from '../lib/serverClock';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { getOwnProfileVisibility } from '@/lib/profiles';
import type { Profile } from '@/types';

type Visibility = Awaited<ReturnType<typeof getOwnProfileVisibility>>;
const sharingHint = 'When you turn this on and save, your profile stays visible for at least 4 hours.';
const hiddenHint = 'When off, you’re hidden from class lists. You can still see classmates’ interests, major and year. Requests show names and reliability. A direct message shares names in that chat.';

export function useProfileVisibility(profile: Profile | null) {
  const id = profile?.id;
  const [saved, setSaved] = useState<Visibility | null>(null);
  const [draft, setDraft] = useState<{ visible: boolean; revision: string } | null>(null);
  const [checking, setChecking] = useState(true);
  const [now, setNow] = useState(serverNow);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    if (!id) return;
    const version = ++request.current;
    try {
      const result = await getOwnProfileVisibility(id);
      if (version !== request.current) return;
      setSaved(result);
      setDraft(current => current?.revision === result.revision ? current : null);
    } catch {
      // Keep unrelated edits available. Sharing needs a successful visibility read.
    } finally {
      if (version === request.current) {
        setChecking(false);
        setNow(serverNow());
      }
    }
  }, [id]);

  useFocusEffect(useCallback(() => {
    void refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        setNow(serverNow());
        void refresh();
      }
    });
    return () => { ++request.current; sub.remove(); };
  }, [refresh]));

  const persisted = saved?.isDiscoverable ?? profile?.isDiscoverable ?? false;
  const until = saved?.hideAvailableAt ? Date.parse(saved.hideAvailableAt) : 0;
  const locked = persisted && until > now;
  useEffect(() => {
    if (!persisted || !until) return;
    // Calibration can move a provisional deadline closer or further away.
    let timer: ReturnType<typeof setTimeout> | undefined;
    function checkDeadline() {
      clearTimeout(timer);
      const current = serverNow();
      setNow(current);
      // A badly skewed device can exceed the platform's signed 32-bit timer limit.
      timer = current < until ? setTimeout(checkDeadline, Math.min(2_147_483_647, Math.ceil(until - current))) : undefined;
    }
    const unsubscribe = subscribeServerClock(checkDeadline);
    checkDeadline();
    return () => { unsubscribe(); clearTimeout(timer); };
  }, [persisted, until]);

  const visible = locked ? true : draft?.visible ?? persisted;
  const hideTime = locked && new Date(Math.ceil(until / 60000) * 60000).toLocaleString(undefined, {
    timeZone: 'America/Vancouver', timeZoneName: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  const hint = locked
    ? `Your profile is visible. You can hide it after ${hideTime}.`
    : `${sharingHint} ${hiddenHint}`;

  function didSave(updated: Profile) {
    setDraft(null);
    // Use the server's write time while re-reading the trigger's exact deadline.
    const newlyVisible = !persisted && visible && updated.isDiscoverable;
    setSaved({
      revision: updated.isDiscoverable === persisted ? saved?.revision ?? '' : '',
      isDiscoverable: updated.isDiscoverable,
      hideAvailableAt: newlyVisible
        ? new Date(Date.parse(updated.updatedAt) + 4 * 60 * 60 * 1000).toISOString()
        : updated.isDiscoverable ? saved?.hideAvailableAt ?? null : null,
    });
    setNow(serverNow());
    void refresh();
  }

  function handleSaveError(error: unknown) {
    if (error && typeof error === 'object' && 'message' in error
        && error.message === 'Profile visibility changed. Review the setting and try again.') {
      setDraft(null);
      setSaved(null);
      void refresh();
      return;
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P0001'
        && 'message' in error && error.message === 'Profile must remain visible for four hours after sharing.') {
      setDraft(null);
      if ('details' in error && typeof error.details === 'string' && Number.isFinite(Date.parse(error.details))) {
        setSaved({ isDiscoverable: true, hideAvailableAt: error.details, revision: '' });
        setNow(serverNow());
      }
      void refresh();
    }
  }

  return {
    visible, hint: !checking && !saved?.revision && !locked
      ? 'Reopen this screen to refresh profile visibility.' : hint,
    disabled: checking || locked || !saved?.revision,
    change: (value: boolean) => {
      if (saved?.revision && !locked) setDraft({ visible: value, revision: saved.revision });
    },
    shareForFourHours: visible && !persisted ? draft?.revision : undefined,
    // An unrelated edit in an older tab must not reapply its copy of the switch.
    update: visible === persisted ? undefined : visible,
    didSave, handleSaveError,
  };
}
