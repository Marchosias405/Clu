import { SEASONS, semesterDates } from '../lib/semesterDates';
import { campusPickerDay } from '../lib/campusTime';
import { COURSE_GRADES, COURSE_REVIEW_TAGS } from '../types/courseReview';
import type { DemoHandler, DemoRow, DemoState } from './types';

const catalog = [
  { code: 'CMPT 120', title: 'Introduction to Computing Science' },
  { code: 'CMPT 225', title: 'Data Structures and Programming' },
  { code: 'CMPT 412', title: 'Computer Vision' },
  { code: 'MATH 151', title: 'Calculus I' },
  { code: 'PSYC 100', title: 'Introduction to Psychology' },
];

function matches(course: typeof catalog[number], args: DemoRow) {
  const query = (args.p_query ?? '').trim().toLowerCase();
  return (!args.p_after_code || course.code > args.p_after_code)
    && (course.code.toLowerCase().replace(/ /g, '').includes(query.replace(/ /g, ''))
      || course.title.toLowerCase().includes(query));
}

const dayStamp = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());

// Fictional four-month terms keep all three course lists usable in any review window.
function calendar(state: DemoState) {
  const day = campusPickerDay(state.now());
  // Pick the latest semester already open in Vancouver, including the pilot.
  const today = dayStamp(day);
  let index = day.getFullYear() * 3 + Math.floor(day.getMonth() / 4);
  const dates = (i: number) => i === 2027 * 3
    ? { starts_on: '2026-12-28', ends_on: '2027-04-26' }
    : semesterDates('sfu', Math.floor(i / 3), SEASONS[i % 3]);
  if (Date.parse(dates(index + 1).starts_on) <= today) index++;
  else if (Date.parse(dates(index).starts_on) > today) index--;
  return [1, 0, -1].map(offset => {
    const i = index + offset;
    const year = Math.floor(i / 3);
    const season = SEASONS[i % 3];
    return {
      id: state.id(), code: year + '-' + season, year, season,
      display_name: season[0].toUpperCase() + season.slice(1) + ' ' + year,
      ...dates(i),
      status: offset === 0 ? 'current' : offset > 0 ? 'upcoming' : 'past',
    };
  });
}

function classmates(state: DemoState, code: string, includeAnonymous: boolean) {
  const viewer = state.profiles[state.me];
  const viewerShares = viewer.is_discoverable && viewer.is_sfu_verified;
  const peers = code === 'CMPT 120' ? state.peers.slice(0, 3) : state.peers.slice(1, 4);
  return peers.filter(id => !state.blocked.has(id) && (includeAnonymous || state.profiles[id].is_discoverable)).map(id => {
    const peer = state.profiles[id];
    const shares = viewerShares && peer.is_discoverable;
    const interests: string[] = peer.is_discoverable ? peer.interests ?? [] : [];
    const shared = interests.filter(name => viewer.interests?.includes(name));
    return {
      profile_id: peer.is_discoverable ? id : null, display_name: shares ? peer.display_name : 'Classmate',
      can_view_profile: shares, is_sfu_verified: shares ? peer.is_sfu_verified : null,
      major: peer.major, year_of_study: peer.year_of_study, avatar_path: null,
      campus_id: shares ? state.campusId : null, campus_display_name: shares ? 'Burnaby' : null,
      same_campus: shares && viewer.campus_id === state.campusId,
      interests, shared_interests: shared, shared_interest_count: shared.length,
    };
  }).sort((a, b) => b.shared_interest_count - a.shared_interest_count);
}

function scores(rows: DemoRow[]) {
  const mean = (field: string) => rows.reduce((sum, row) => sum + Number(row[field]), 0) / rows.length;
  return {
    review_count: rows.length,
    average_difficulty: rows.length ? Math.round(10 * mean('difficulty')) / 10 : null,
    average_workload: rows.length ? Math.round(10 * mean('workload')) / 10 : null,
    recommend_percent: rows.length ? Math.round(100 * mean('recommend')) : null,
    grade_counts: COURSE_GRADES.map(grade => ({ grade, count: rows.filter(r => r.grade === grade).length })),
    top_tags: COURSE_REVIEW_TAGS.map(tag => ({ tag, count: rows.filter(r => r.tags.includes(tag)).length }))
      .filter(row => row.count).sort((a, b) => b.count - a.count),
  };
}

export function createCourses(state: DemoState): DemoHandler {
  const terms = calendar(state);
  const [next, initial, previous] = terms;
  const courses = terms.flatMap(term => catalog.map(course => ({
    ...course, id: state.id(), status: 'active',
    campus_id: state.campusId, campus_display_name: 'Burnaby',
    units: 3, degree_level: 'undergraduate', delivery_mode: 'in_person',
    academic_terms: term, campuses: { id: state.campusId, display_name: 'Burnaby' },
  })));
  const memberships = new Map<string, DemoRow>();
  const timestamp = () => new Date(state.now()).toISOString();
  for (const course of courses) {
    const term = course.academic_terms;
    if (course.code !== (term === initial ? 'CMPT 120' : term === next ? 'CMPT 412' : 'MATH 151')) continue;
    memberships.set(course.id, {
      courses: course, status: term === previous ? 'completed' : 'enrolled',
      joined_at: term === previous ? previous.starts_on + 'T20:00:00Z' : timestamp(),
      ended_at: term === previous ? previous.ends_on + 'T20:00:00Z' : null,
    });
  }

  const reviews = new Map<string, DemoRow>();
  function seed(code: string, index: number, comment: string, tags: string[]) {
    const id = state.id();
    const date = previous.ends_on + 'T' + (16 + index) + ':00:00Z';
    reviews.set(id, {
      id, course_code: code, term_id: previous.id, term_name: previous.display_name,
      is_mine: false, is_hidden: false, major: state.profiles[state.peers[index]].major,
      difficulty: 2 + index, workload: 3 + index, recommend: true, grade: index ? 'B+' : 'A-',
      comment, tags, tips: null, instructor: null, created_at: date, updated_at: date,
    });
  }
  seed('CMPT 120', 0, 'The weekly labs helped me understand loops. Try the examples before class.', ['Practical skills']);
  seed('CMPT 120', 1, 'My favourite part was building a small game with a partner.', ['Group work', 'Interesting']);
  seed('MATH 151', 1, 'Working through past midterms in a study group really helped.', ['Exam heavy']);

  return ({ rpc, name, method, args }) => {
    if (name !== 'academic_terms' && !name.includes('course')) return;

    // Match coursePeriods across Vancouver midnight. Courses and memberships
    // reference these same terms, so advancing the calendar preserves their IDs.
    const today = dayStamp(campusPickerDay(state.now()));
    const current = terms.find(term => Date.parse(term.starts_on) <= today);
    for (const term of terms) {
      term.status = term === current ? 'current' : Date.parse(term.starts_on) > today ? 'upcoming' : 'past';
    }
    const active = [...memberships.values()].filter(m => m.status !== 'left');
    if (!rpc) {
      if (method !== 'GET') return;
      if (name === 'academic_terms') return terms;
      if (name === 'course_memberships') return active.sort((a, b) => b.joined_at.localeCompare(a.joined_at));
      return;
    }
    const course = courses.find(c => c.id === args.p_course_id);
    const membership = memberships.get(args.p_course_id);
    const code = args.p_course_code;
    const entry = catalog.find(c => c.code === code);
    const rows = [...reviews.values()].filter(r => r.course_code === code);
    const eligible = active.filter(m => m.courses.code === code && m.courses.academic_terms.status !== 'upcoming')
      .map(m => m.courses.academic_terms);
    switch (name) {
      case 'search_course_catalog':
        return courses.filter(c => c.academic_terms.id === args.p_term_id && c.status === 'active' && matches(c, args))
          .slice(0, args.p_limit);
      case 'join_my_course':
        if (!course || course.status !== 'active') throw new Error('Course unavailable.');
        if (membership?.status === 'enrolled') return 'already_enrolled';
        memberships.set(course.id, { courses: course, status: 'enrolled', joined_at: timestamp(), ended_at: null });
        return membership ? 'rejoined' : 'joined';
      case 'leave_my_course':
        if (membership?.status !== 'enrolled') return 'already_left';
        membership.status = 'left';
        return 'left';
      case 'get_course_classmates':
      case 'get_course_classmates_v2':
        if (!course || course.academic_terms !== current || membership?.status !== 'enrolled') {
          throw new Error('Join a current course to view classmates.');
        }
        return classmates(state, course.code, name === 'get_course_classmates_v2');
      case 'search_catalog_review_courses':
        return catalog.filter(c => matches(c, args)).slice(0, args.p_limit)
          .map(c => ({ course_code: c.code, title: c.title }));
      case 'get_course_review_summary':
        if (!entry) return { is_unlisted: true };
        return {
          course_code: code, title: entry.title, ...scores(rows), eligible_terms: eligible,
          past_terms: terms.filter(t => t.status === 'past'), my_reviews: rows.filter(r => r.is_mine),
        };
      case 'list_course_reviews_with_major':
        return rows.filter(r => !args.p_before_created_at || r.created_at < args.p_before_created_at
          || (r.created_at === args.p_before_created_at && r.id < args.p_before_id))
          .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
          .slice(0, args.p_limit);
      case 'list_my_unlisted_course_reviews':
        return [];
      case 'save_my_course_review': {
        const term = terms.find(t => t.id === args.p_term_id);
        const own = rows.find(r => r.is_mine && r.term_id === args.p_term_id);
        const viewer = state.profiles[state.me];
        if (!entry || !viewer.is_sfu_verified || !term || (!own && term.status !== 'past' && !eligible.includes(term))) {
          throw new Error('Choose a course you have taken.');
        }
        const id = own?.id ?? state.id();
        const date = timestamp();
        reviews.set(id, {
          id, course_code: code, term_id: term.id, term_name: term.display_name, major: viewer.major,
          difficulty: args.p_difficulty, workload: args.p_workload, recommend: args.p_recommend,
          grade: args.p_grade, comment: args.p_comment, tips: args.p_tips, instructor: args.p_instructor,
          tags: args.p_tags, is_mine: true, is_hidden: false, created_at: own?.created_at ?? date, updated_at: date,
        });
        return id;
      }
      case 'delete_my_course_review':
        return reviews.get(args.p_review_id)?.is_mine === true && reviews.delete(args.p_review_id);
    }
  };
}
