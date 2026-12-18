import { Image } from 'expo-image';
import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { loadAdminProfileAvatar } from '../lib/adminProfileAvatar';
import { moderationStyles } from './ModerationShell';

type Props = { userId: string; profileId: string; path: string };

export function AdminProfileAvatar(props: Props) {
  // A different reviewer, student or photo must start without the previous image.
  return <ProfilePhoto key={JSON.stringify([props.userId, props.profileId, props.path])} {...props} />;
}

function ProfilePhoto({ userId, profileId, path }: Props) {
  const [uri, setUri] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setUri(null);
    }, 15000);
    void loadAdminProfileAvatar(userId, profileId, path, controller.signal)
      .catch(() => null)
      .then(photo => {
        clearTimeout(timeout);
        if (!controller.signal.aborted) setUri(photo);
      });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [userId, profileId, path]);

  if (!uri) return <Text style={moderationStyles.small}>
    {uri === undefined ? 'Loading profile photo…' : 'Profile photo unavailable.'}
  </Text>;
  return <Image source={{ uri }} cachePolicy="none" contentFit="contain" accessibilityLabel="Student profile photo"
    style={{ width: 160, height: 160, maxWidth: '100%' }} onError={() => setUri(null)} />;
}
