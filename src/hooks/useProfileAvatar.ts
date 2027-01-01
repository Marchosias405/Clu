import { useEffect, useState } from 'react';
import { getProfileAvatarSignedUrl } from '@/lib/avatars';

type Photo = { path: string; url: string | null };

export function useProfileAvatar(path?: string | null) {
  const [photo, setPhoto] = useState<Photo | null>(null);

  useEffect(() => {
    setPhoto(null);
    if (!path) return;
    let active = true;
    void getProfileAvatarSignedUrl(path).then(
      url => { if (active) setPhoto({ path, url }); },
      () => { if (active) setPhoto({ path, url: null }); },
    );
    return () => { active = false; };
  }, [path]);

  const current = path && photo?.path === path ? photo : null;
  return {
    avatarSignedUrl: current?.url ?? null,
    isLoadingAvatar: !!path && !current,
    avatarError: current && !current.url ? 'Unable to load your profile photo.' : null,
  };
}
