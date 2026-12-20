import { useEffect, useState } from 'react';
import { getProfileSocialLinks, replaceProfileSocialLinks } from '@/lib/profiles';
import type { ProfileSocialLinksInput } from '@/types/profile';

const empty: ProfileSocialLinksInput = {
  linkedinValue: '', linkedinVisible: false,
  instagramValue: '', instagramVisible: false,
};
const linkedinUrl = /^https:\/\/([a-z0-9-]+\.)?linkedin\.com\/in\/[^\s]+$/i;
const instagramName = /^[A-Za-z0-9._]+$/;

export function useProfileSocialLinks(profileId: string | undefined, enabled = true) {
  const [saved, setSaved] = useState<ProfileSocialLinksInput | null>(null);
  const [draft, setDraft] = useState(empty);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setSaved(null);
    setDraft(empty);
    setLoadError(null);
    if (!enabled || !profileId) return;

    let active = true;
    getProfileSocialLinks(profileId).then(({ linkedin, instagram }) => {
      if (!active) return;
      const links = {
        linkedinValue: linkedin?.value ?? '',
        linkedinVisible: linkedin?.isVisible ?? false,
        instagramValue: instagram?.value ?? '',
        instagramVisible: instagram?.isVisible ?? false,
      };
      setSaved(links);
      setDraft(links);
    }).catch(() => {
      if (active) setLoadError('Couldn’t load social links. You can still save your profile.');
    });
    return () => { active = false; };
  }, [attempt, enabled, profileId]);

  function change(patch: Partial<ProfileSocialLinksInput>) {
    setDraft(current => {
      const next = { ...current, ...patch };
      if (!next.linkedinValue.trim()) next.linkedinVisible = false;
      if (!next.instagramValue.trim()) next.instagramVisible = false;
      return next;
    });
  }

  const next = {
    ...draft,
    linkedinValue: draft.linkedinValue.trim(),
    instagramValue: draft.instagramValue.trim(),
  };
  // The RPC replaces both platforms. Never treat an unread link as a removal.
  const changed = enabled && saved !== null && (
    next.linkedinValue !== saved.linkedinValue || next.linkedinVisible !== saved.linkedinVisible ||
    next.instagramValue !== saved.instagramValue || next.instagramVisible !== saved.instagramVisible
  );

  let validationError: string | null = null;
  if (changed && next.linkedinValue && !linkedinUrl.test(next.linkedinValue)) {
    validationError = 'Enter a LinkedIn profile URL like https://www.linkedin.com/in/username or leave the field blank.';
  } else if (changed && next.instagramValue && !instagramName.test(next.instagramValue)) {
    validationError = 'Use letters, numbers, periods or underscores for Instagram, or leave the field blank.';
  }

  async function save() {
    if (!changed || !profileId) return;
    if (validationError) throw new Error(validationError);
    await replaceProfileSocialLinks(profileId, next);
    setSaved(next);
    setDraft(next);
  }

  return {
    draft, change, save, validationError, loadError,
    loading: enabled && !saved && !loadError,
    retry: () => setAttempt(value => value + 1),
  };
}
