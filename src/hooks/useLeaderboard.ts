import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  leaderboardPhotos, readLeaderboard, setLeaderboardPrivacy, type Leaderboard,
} from '@/lib/leaderboard';

type Action =
  | { kind: 'refresh' }
  | { kind: 'open'; profileId: string }
  | { kind: 'save'; private: boolean; revision: string };

export function useLeaderboard(userId: string) {
  const router = useRouter();
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [photos, setPhotos] = useState(new Map<string, string>());
  const [pending, setPending] = useState<Action | null>(null);
  const [notice, setNotice] = useState('');
  const [editing, showSheet] = useState(false);
  const active = useRef(false);
  const request = useRef(0);
  const busy = useRef(false);
  const sheetOpen = useRef(false);
  const setEditing = useCallback((open: boolean) => {
    if (open && busy.current) return;
    sheetOpen.current = open;
    showSheet(open);
  }, []);

  const run = useCallback(async (action: Action) => {
    if (!active.current || busy.current || (sheetOpen.current && action.kind !== 'save')) return;
    const ticket = ++request.current;
    busy.current = true;
    setPending(action);
    setNotice('');
    try {
      const next = action.kind === 'save'
        ? await setLeaderboardPrivacy(userId, action.private, action.revision)
        : await readLeaderboard(userId);
      if (ticket !== request.current) return;
      setBoard(next);
      if (action.kind === 'save') setEditing(false);
      if (action.kind === 'open') {
        // Recheck membership and consent. A rank may now belong to someone else.
        const match = next.entries.find(row => row.profile_id === action.profileId);
        if (!match) {
          setNotice('This profile is no longer available on the leaderboard.');
        } else if (match.is_self) {
          router.push('/(tabs)/profile');
        } else {
          router.push({ pathname: '/students/[id]', params: { id: action.profileId } });
        }
      }
    } catch (error) {
      if (ticket !== request.current) return;
      // Never keep disclosing a cached list after losing access or a failed check.
      setBoard(null);
      setEditing(false);
      const conflict = error && typeof error === 'object' && 'code' in error && error.code === '40001';
      setNotice(conflict ? 'Your leaderboard preference changed on another device. Refresh to review it.'
        : action.kind === 'save' ? 'Couldn’t confirm your preference. Refresh to check it before trying again.'
        : 'Couldn’t load the leaderboard. Check your connection and try again.');
    } finally {
      if (ticket === request.current) {
        busy.current = false;
        setPending(null);
      }
    }
  }, [router, userId, setEditing]);

  const refresh = useCallback(() => { void run({ kind: 'refresh' }); }, [run]);
  useFocusEffect(useCallback(() => {
    function pause() {
      active.current = false;
      ++request.current;
      busy.current = false;
      setBoard(null);
      setNotice('');
      setEditing(false);
      setPending(null);
    }
    function resume() {
      active.current = true;
      refresh();
    }
    if (!AppState.currentState || AppState.currentState === 'active') resume();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') resume();
      else pause();
    });
    const timer = setInterval(refresh, 60000);
    return () => {
      listener.remove();
      clearInterval(timer);
      pause();
    };
  }, [refresh, setEditing]));

  useEffect(() => {
    if (!board) {
      setPhotos(new Map());
      return;
    }
    let current = true;
    void leaderboardPhotos(userId, board.entries).then(urls => {
      if (current) setPhotos(urls);
    }).catch(() => { if (current) setPhotos(new Map()); });
    return () => { current = false; };
  }, [board, userId]);

  return { board, photos, pending, notice, editing, setEditing, refresh, run };
}
