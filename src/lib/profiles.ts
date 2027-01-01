import { supabase } from "@/lib/supabase";
import type {
  Campus,
  Interest,
  Profile,
  ProfileSocialLink,
  ProfileSocialLinks,
  ProfileSocialLinksInput,
  ProfileUpdateInput,
  SocialPlatform,
} from "@/types";

type ProfileRow = {
  id: string;
  display_name: string | null;
  bio?: string | null;
  major: string | null;
  year_of_study: number | null;
  campus_id: string | null;
  avatar_path: string | null;
  is_discoverable: boolean;
  is_sfu_verified: boolean | null;
  onboarding_completed_at: string | null;
  created_at: string;
  updated_at: string;
};

type CampusRow = {
  id: string;
  slug: string;
  display_name: string;
};

type InterestRow = {
  id: string;
  slug: string;
  display_name: string;
  is_active: boolean;
};

type ProfileSocialLinkRow = {
  profile_id: string;
  platform: SocialPlatform;
  value: string;
  is_visible: boolean;
  created_at: string;
  updated_at: string;
};

const LEGACY_PROFILE_SELECT = `
  id,
  display_name,
  major,
  year_of_study,
  campus_id,
  avatar_path,
  is_discoverable,
  is_sfu_verified,
  onboarding_completed_at,
  created_at,
  updated_at
`;
const PROFILE_SELECT = `${LEGACY_PROFILE_SELECT}, bio`;

// The web pilot and Production can receive migrations at different times.
function missingBio(error: { code: string; message: string } | null) {
  return (error?.code === "42703" || error?.code === "PGRST204") && /\bbio\b/i.test(error.message);
}

function mapProfile(row: ProfileRow): Profile {
  return {
    id: row.id,
    displayName: row.display_name,
    bio: row.bio,
    major: row.major,
    yearOfStudy: row.year_of_study,
    campusId: row.campus_id,
    avatarPath: row.avatar_path,
    isDiscoverable: row.is_discoverable,
    isSfuVerified: row.is_sfu_verified ?? null,
    onboardingCompletedAt: row.onboarding_completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCampus(row: CampusRow): Campus {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
  };
}

function mapInterest(row: InterestRow): Interest {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    isActive: row.is_active,
  };
}

function mapProfileSocialLink(
  row: ProfileSocialLinkRow
): ProfileSocialLink {
  return {
    profileId: row.profile_id,
    platform: row.platform,
    value: row.value,
    isVisible: row.is_visible,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getProfileById(
  profileId: string
): Promise<Profile | null> {
  const read = (columns: string) => supabase
    .from("profiles")
    .select(columns)
    .eq("id", profileId)
    .maybeSingle<ProfileRow>();
  const result = await read(PROFILE_SELECT);
  const { data, error } = missingBio(result.error) ? await read(LEGACY_PROFILE_SELECT) : result;

  if (error) {
    throw error;
  }

  return data ? mapProfile(data as ProfileRow) : null;
}

export async function getOwnProfileVisibility(profileId: string) {
  const { data, error } = await supabase
    .from("profiles")
    .select("is_discoverable,visibility_revision,profile_visibility_cooldowns(hide_available_at)")
    .eq("id", profileId)
    .single<{
      is_discoverable: boolean;
      visibility_revision: string | null;
      profile_visibility_cooldowns: { hide_available_at: string } | null;
    }>();
  if (error) throw error;
  return {
    isDiscoverable: data.is_discoverable,
    revision: data.visibility_revision ?? profileId,
    hideAvailableAt: data.profile_visibility_cooldowns?.hide_available_at ?? null,
  };
}

export async function updateProfile(
  profileId: string,
  input: ProfileUpdateInput
): Promise<Profile> {
  const payload: Record<string, unknown> = {};

  if (input.displayName !== undefined) {
    payload.display_name = input.displayName;
  }

  if (input.bio !== undefined) {
    payload.bio = input.bio?.trim() || null;
  }

  if (input.major !== undefined) {
    payload.major = input.major;
  }

  if (input.yearOfStudy !== undefined) {
    payload.year_of_study = input.yearOfStudy;
  }

  if (input.campusId !== undefined) {
    payload.campus_id = input.campusId;
  }

  if (input.avatarPath !== undefined) {
    payload.avatar_path = input.avatarPath;
  }

  if (input.isDiscoverable !== undefined) {
    if (input.isDiscoverable) {
      if (!input.shareForFourHours) throw new Error("Reload your profile before sharing.");
      payload.share_for_four_hours = input.shareForFourHours;
    }
    payload.is_discoverable = input.isDiscoverable;
  }

  const write = (columns: string) => supabase
    .from("profiles")
    .update(payload)
    .eq("id", profileId)
    .select(columns)
    .single<ProfileRow>();
  const result = await write(PROFILE_SELECT);
  // Only retry a rejected projection. Never drop a student's bio edit.
  const { data, error } = input.bio === undefined && missingBio(result.error)
    ? await write(LEGACY_PROFILE_SELECT) : result;

  if (error) {
    throw error;
  }

  return mapProfile(data as ProfileRow);
}

export async function getCampuses(): Promise<Campus[]> {
  const { data, error } = await supabase
    .from("campuses")
    .select("id, slug, display_name")
    .order("display_name");

  if (error) {
    throw error;
  }

  return (data as CampusRow[]).map(mapCampus);
}

export async function getInterests(): Promise<Interest[]> {
  const { data, error } = await supabase
    .from("interests")
    .select("id, slug, display_name, is_active")
    .eq("is_active", true)
    .order("display_name");

  if (error) {
    throw error;
  }

  return (data as InterestRow[]).map(mapInterest);
}

export async function getProfileInterests(
  profileId: string
): Promise<Interest[]> {
  const { data, error } = await supabase
    .from("profile_interests")
    .select(
      `
        interests (
          id,
          slug,
          display_name,
          is_active
        )
      `
    )
    .eq("profile_id", profileId);

  if (error) {
    throw error;
  }

  return data.flatMap((row) => {
    const interest = row.interests;

    if (!interest || Array.isArray(interest)) {
      return [];
    }

    return [mapInterest(interest as InterestRow)];
  });
}

export async function replaceProfileInterests(
  profileId: string,
  interestIds: string[]
): Promise<void> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError) {
    throw userError;
  }

  if (!user || user.id !== profileId) {
    throw new Error("You can only update your own profile interests.");
  }

  const uniqueInterestIds = [...new Set(interestIds)];

  const { error } = await supabase.rpc("replace_my_profile_interests", {
    p_interest_ids: uniqueInterestIds,
  });

  if (error) {
    throw error;
  }
}

export async function getProfileSocialLinks(
  profileId: string
): Promise<ProfileSocialLinks> {
  const { data, error } = await supabase
    .from("profile_social_links")
    .select(
      `
        profile_id,
        platform,
        value,
        is_visible,
        created_at,
        updated_at
      `
    )
    .eq("profile_id", profileId);

  if (error) {
    throw error;
  }

  const result: ProfileSocialLinks = {
    linkedin: null,
    instagram: null,
  };

  for (const row of data as ProfileSocialLinkRow[]) {
    const socialLink = mapProfileSocialLink(row);

    if (socialLink.platform === "linkedin") {
      result.linkedin = socialLink;
    } else if (socialLink.platform === "instagram") {
      result.instagram = socialLink;
    }
  }

  return result;
}

export async function replaceProfileSocialLinks(
  profileId: string,
  input: ProfileSocialLinksInput
): Promise<void> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError) {
    throw userError;
  }

  if (!user || user.id !== profileId) {
    throw new Error("You can only update your own social links.");
  }

  const { error } = await supabase.rpc(
    "replace_my_profile_social_links",
    {
      p_linkedin_value: input.linkedinValue,
      p_linkedin_visible: input.linkedinVisible,
      p_instagram_value: input.instagramValue,
      p_instagram_visible: input.instagramVisible,
    }
  );

  if (error) {
    throw error;
  }
}
