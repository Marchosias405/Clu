export type Campus = {
  id: string;
  slug: string;
  displayName: string;
};

export type Interest = {
  id: string;
  slug: string;
  displayName: string;
  isActive: boolean;
};

export type Profile = {
  id: string;
  displayName: string | null;
  // Undefined only when connected to an older schema without the bio column.
  bio?: string | null;
  major: string | null;
  yearOfStudy: number | null;
  campusId: string | null;
  avatarPath: string | null;
  isDiscoverable: boolean;
  isSfuVerified: boolean | null;
  onboardingCompletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ProfileUpdateInput = {
  displayName?: string;
  bio?: string | null;
  major?: string | null;
  yearOfStudy?: number | null;
  campusId?: string | null;
  avatarPath?: string | null;
  isDiscoverable?: boolean;
  shareForFourHours?: string;
};

export type SocialPlatform = "linkedin" | "instagram";

export type ProfileSocialLink = {
  profileId: string;
  platform: SocialPlatform;
  value: string;
  isVisible: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ProfileSocialLinks = {
  linkedin: ProfileSocialLink | null;
  instagram: ProfileSocialLink | null;
};

export type ProfileSocialLinksInput = {
  linkedinValue: string;
  linkedinVisible: boolean;
  instagramValue: string;
  instagramVisible: boolean;
};
