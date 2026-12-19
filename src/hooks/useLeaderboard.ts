import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  leaderboardPhotos, readLeaderboard, setLeaderboardPrivacy, type Leaderboard,
} from '@/lib/leaderboard';
import { messagingError, startLeaderboardConversation } from '@/lib/messages';

type Action =
  | { kind: 'refresh' }
  | { kind: 'open'; profileId: string }
  | { kind: 'message'; profileId: string }
  | { kind: 'save'; private: boolean; revision: string };

export function useLeaderboard(userId: string) {
  const router = useRouter();
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [photos, setPhotos] = useState(new Map<string, string>());
  const [pending, setPending] = useState<Action | null>(null);
  const [notice, setNotice] = useState('');
  const [editing, showSheet] = useState(false);
  const [profileId, selectProfile] = useState<string | null>(null);
  // Never keep a second copy of profile data after a refresh or a downgrade.
  const selected = profileId ? board?.entries.find(entry => entry.profile_id === profileId) : undefined;
  useEffect(() => {
    if (profileId && !selected) {
      selectProfile(null);
      setNotice('This profile is no longer available on the leaderboard.');
    }
  }, [profileId, selected]);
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
      if (action.kind === 'message') {
        const id = await startLeaderboardConversation(userId, action.profileId);
        if (ticket !== request.current) return;
        selectProfile(null);
        router.push({ pathname: '/messages/[id]', params: { id } });
        return;
      }
      const next = action.kind === 'save'
        ? await setLeaderboardPrivacy(userId, action.private, action.revision)
        : await readLeaderboard(userId);
      if (ticket !== request.current) return;
      setBoard(next);
      if (action.kind === 'save') setEditing(false);
      if (action.kind === 'open') {
        // Recheck membership and consent. A rank may now belong to someone else.
        selectProfile(action.profileId);
      }
    } catch (error) {
      if (ticket !== request.current) return;
      // Never keep disclosing a cached list after losing access or a failed check.
      setBoard(null);
      selectProfile(null);
      setEditing(false);
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      if (action.kind === 'message' && code === '42501') {
        let fresh: Leaderboard | null = null;
        try {
          fresh = await readLeaderboard(userId);
        } catch (refreshError) {
          if (ticket !== request.current) return;
          if (refreshError && typeof refreshError === 'object' && 'code' in refreshError && refreshError.code === 'PT403') {
            setNotice(messagingError(refreshError));
            return;
          }
        }
        if (ticket !== request.current) return;
        if (fresh) {
          setBoard(fresh);
          setNotice('This chat is no longer available from the leaderboard.');
          return;
        }
      }
      setNotice(code === 'PT403' ? messagingError(error)
        : code === 'PT409' ? 'Your leaderboard preference changed on another device. Refresh to review it.'
        : action.kind === 'message' ? 'Couldn’t open this chat. Refresh the leaderboard to check access.'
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
      selectProfile(null);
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

  return { board, photos, pending, notice, editing, setEditing, refresh, run, selected, closeProfile: () => selectProfile(null) };
}
