import { SAMPLE_ID_PREFIX, type DemoHandler, type DemoRow, type DemoState } from './types';

const students = [
  ['Alex Park', 'Computing Science', 2, 'Hiking', 'Photography', 'Learning to code, usually with a camera in my bag.'],
  ['Maya Chen', 'Interactive Arts and Technology', 3, 'Design', 'Photography', 'Design club volunteer. Always up for a photo walk.'],
  ['Noah Patel', 'Mathematics', 2, 'Chess', 'Hiking', 'Happy to compare approaches to practice problems.'],
  ['Sofia Diaz', 'Economics', 1, 'Music', 'Chess', 'Learning guitar.'],
  ['Eli Brooks', 'Biology', 4, 'Hiking', 'Music', 'Ask me about the trails near campus.'],
  ['Zoe Kim', 'Communication', 2, 'Design', 'Music', 'I make posters and zines.'],
] as const;

export function createState(now: () => number): DemoState {
  let next = 0;
  const id = () => SAMPLE_ID_PREFIX + String(++next).padStart(12, '0');
  const campusId = id();
  const [me, ...peers] = students.map(id);
  const created = new Date(now() - 14 * 86400000).toISOString();
  const profiles: Record<string, DemoRow> = {};
  [me, ...peers].forEach((key, index) => {
    const [display_name, major, year_of_study, a, b, bio] = students[index];
    profiles[key] = {
      id: key, points: [150, 240, 180, 120, 100, 0][index], display_name, major, year_of_study, interests: [a, b], bio,
      is_discoverable: key !== peers[2], is_sfu_verified: key !== peers[4],
      avatar_path: null, campus_id: campusId, visibility_revision: id(),
      profile_visibility_cooldowns: null, onboarding_completed_at: created, created_at: created, updated_at: created,
    };
  });
  return {
    me, peers, profiles, id, now, campusId, balance: 150, reserved: 0, history: [], blocked: new Set(),
    requestId: id(), requestTitle: 'Pick up a poster from the print shop',
    openChat: () => { throw new Error('Conversation unavailable'); },
  };
}

function leaderboard(state: DemoState): DemoHandler {
  let identity_private = false;
  let revision = state.id();
  return ({ name, args }) => {
    if (name !== 'get_points_leaderboard' && name !== 'set_leaderboard_privacy') return;
    if (name === 'set_leaderboard_privacy') {
      if (args.p_revision !== revision) throw new Error('Refresh the leaderboard');
      identity_private = args.p_identity_private === true;
      revision = state.id();
    }
    const viewer = state.profiles[state.me];
    const entries = [state.me, ...state.peers].map(key => {
      const person = state.profiles[key];
      const is_self = key === state.me;
      const anonymous = is_self ? identity_private : key === state.peers[3] || state.blocked.has(key);
      const full = !anonymous && person.is_discoverable;
      return {
        is_self, access_level: anonymous ? 'anonymous' : full ? 'profile' : 'name',
        profile_id: full ? key : null, display_name: anonymous ? null : person.display_name,
        major: person.major, points: is_self ? state.balance : person.points,
        year_of_study: full ? person.year_of_study : null, interests: full ? person.interests : null,
        is_sfu_verified: full ? person.is_sfu_verified : null, avatar_path: null,
      };
    }).sort((a, b) => b.points - a.points).map((entry, i) => ({ ...entry, rank: i + 1 }));
    return { identity_private, revision, entries, viewer: {
      display_name: viewer.display_name, major: viewer.major, is_discoverable: viewer.is_discoverable,
    } };
  };
}

export function createProfiles(state: DemoState): DemoHandler {
  const { me, profiles, blocked, id, campusId, now } = state;
  const own = profiles[me];
  const campuses = ['Burnaby', 'Surrey', 'Vancouver'].map((display_name, i) => ({
    id: i === 0 ? campusId : id(), display_name, slug: display_name.toLowerCase(),
  }));
  const interests = ['Chess', 'Design', 'Hiking', 'Music', 'Photography', 'Reading', 'Robotics', 'Sports']
    .map(display_name => ({ id: id(), display_name, slug: display_name.toLowerCase(), is_active: true }));
  let links: DemoRow[] = [];
  const board = leaderboard(state);
  const iso = () => new Date(now()).toISOString();

  return op => {
    const { name, args, method, query, rpc } = op;
    if (rpc) {
      switch (name) {
        case 'is_my_sfu_verified': return true;
        case 'get_my_account_standing': return { suspended: false, warning_count: 0, suspended_until: null, notices: [] };
        case 'get_my_moderation_access': return { role: null };
        case 'get_my_moderation_actions': return [];
        case 'replace_my_profile_interests':
          own.interests = interests.filter(item => args.p_interest_ids.includes(item.id)).map(item => item.display_name);
          return null;
        case 'replace_my_profile_social_links':
          links = ['linkedin', 'instagram'].flatMap(platform => {
            const value = args['p_' + platform + '_value'];
            return value ? [{ profile_id: me, platform, value, is_visible: !!args['p_' + platform + '_visible'],
              created_at: iso(), updated_at: iso() }] : [];
          });
          return null;
        default: return board(op);
      }
    }
    if (name === 'campuses' && method === 'GET') return campuses;
    if (name === 'interests' && method === 'GET') return interests;
    if (!['profiles', 'profile_interests', 'profile_social_links'].includes(name)) return;
    const key = query.get(name === 'profiles' ? 'id' : 'profile_id')?.replace(/^eq\./, '') ?? '';
    const person = profiles[key];
    if (!person || (key !== me && (blocked.has(key) || !person.is_discoverable))) return [];
    if (method === 'PATCH' && name === 'profiles' && key === me) {
      if (args.is_discoverable !== undefined && args.is_discoverable !== own.is_discoverable) {
        if (!args.is_discoverable && Date.parse(own.profile_visibility_cooldowns?.hide_available_at) > now()) {
          throw new Error('Sharing period still active');
        }
        own.visibility_revision = id();
        own.profile_visibility_cooldowns = args.is_discoverable
          ? { hide_available_at: new Date(now() + 4 * 3600000).toISOString() } : null;
      }
      for (const field of ['display_name', 'bio', 'major', 'year_of_study', 'campus_id', 'is_discoverable']) {
        if (field in args) own[field] = args[field];
      }
      own.updated_at = iso();
      return [own];
    }
    if (method !== 'GET') return;
    if (name === 'profile_interests') return interests.filter(item => person.interests.includes(item.display_name)).map(item => ({ interests: item }));
    if (name === 'profile_social_links') return key === me ? links : [];
    return [person];
  };
}
