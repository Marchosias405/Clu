import type { DemoHandler, DemoRow, DemoState } from './types';

// Session-only fixtures. These handlers have no client, storage or network dependency.
function check(condition: unknown, code = '22023'): asserts condition {
  if (!condition) throw Object.assign(new Error('This demo request changed. Refresh to continue.'), { code });
}

function page(rows: DemoRow[], { p_offset = 0, p_limit = 20 }: DemoRow) {
  return rows.slice(p_offset, p_offset + p_limit);
}

// Only the read filters used by requests, requestContacts and requestConversations.
function select(rows: DemoRow[], params: URLSearchParams) {
  const filtered = rows.filter(row => {
    for (const [field, filter] of params.entries()) {
      if (['select', 'order', 'offset', 'limit'].includes(field)) continue;
      const value = row[field];
      if (filter.startsWith('eq.') && String(value) === filter.slice(3)) continue;
      if (filter.startsWith('in.(') && filter.slice(4, -1).split(',').includes(String(value))) continue;
      if (filter.startsWith('lt.') && Number(value) < Number(filter.slice(3))) continue;
      if (filter === 'is.null' && value === null) continue;
      if (filter === 'not.is.null' && value != null) continue;
      return false;
    }
    return true;
  });
  for (const sort of (params.get('order') ?? '').split(',').reverse()) {
    if (!sort) continue;
    const [key, direction] = sort.split('.');
    filtered.sort((a, b) => (a[key] === b[key] ? 0 : a[key] < b[key] ? -1 : 1) * (direction === 'desc' ? -1 : 1));
  }
  const offset = Number(params.get('offset'));
  return filtered.slice(offset, offset + Number(params.get('limit') ?? filtered.length));
}

export function createJobs(state: DemoState): DemoHandler {
  const { me, peers, profiles, blocked, now, id } = state;
  const iso = (hours = 0) => new Date(now() + hours * 3600000).toISOString();
  const jobs: DemoRow[] = [];
  const offers: DemoRow[] = [];
  const holds: DemoRow[] = [];
  const { history } = state;
  const belongs = (job: DemoRow) => job.owner_id === me;
  const active = (job: DemoRow) => ['open', 'accepted'].includes(job.status) && Date.parse(job.deadline_at) > now();
  const team = (job: DemoRow) => offers.filter(o => o.request_id === job.id);
  const assignments = (job: DemoRow) => holds.filter(h => h.request_id === job.id);
  const other = (hold: DemoRow) => hold.poster_id === me ? hold.helper_id : hold.poster_id;
  const readable = (job: DemoRow) => belongs(job) || (active(job) && !blocked.has(job.owner_id)) || assignments(job).length > 0;

  function findJob(key: string) {
    const job = jobs.find(j => j.id === key);
    check(job && readable(job), '42501');
    return job;
  }

  function post(key: string, owner: string, fields: DemoRow, hours = 0) {
    const job: DemoRow = {
      id: key, owner_id: owner, owner_archived_at: null, created_at: iso(hours),
      category: 'other', deadline_at: iso(24), people_needed: 1, points: 10,
      offer_round: 1, status: 'open', team_revision: null, selected_helper_count: 0,
      campus_id: state.campusId, campuses: { display_name: 'Burnaby', slug: 'burnaby' },
      is_urgent: false, ...fields,
    };
    jobs.unshift(job);
    return job;
  }

  function offer(job: DemoRow, helper: string, message: string | null, status = 'pending', hours = 0) {
    const row = { id: id(), request_id: job.id, offer_round: job.offer_round, offering_user_id: helper,
      created_at: iso(hours), message, status };
    offers.unshift(row);
    return row;
  }

  // Each accepted helper has an independent assignment number for DMs and ratings.
  function reserve(job: DemoRow, helper: string) {
    const slot = Math.max(job.offer_round, ...assignments(job).map(h => h.offer_round + 1));
    const hold: DemoRow = { request_id: job.id, poster_id: job.owner_id, helper_id: helper,
      offer_round: slot, amount: job.points, status: 'reserved', my_score: null, received_score: null };
    holds.unshift(hold);
    return hold;
  }

  const past = post(id(), peers[3], {
    category: 'event_help', title: 'Photograph the club showcase', room_location: 'Convocation Mall',
    description: 'Capture a few photos of our club displays.', deadline_at: iso(-24),
    points: 50, status: 'completed', selected_helper_count: 1, team_revision: 2,
  }, -72);
  offer(past, me, 'I have a camera and can stay for the afternoon.', 'accepted', -60);
  Object.assign(reserve(past, me), { status: 'settled', received_score: 5 });
  history.push(
    { id: id(), kind: 'request_received', amount: 50, created_at: iso(-24), request_id: past.id },
    { id: id(), kind: 'starter_grant', amount: 100, created_at: iso(-96), request_id: null },
  );
  const helping = post(id(), peers[2], {
    title: 'Practice a five-minute presentation', room_location: 'Bennett Library',
    description: 'Listen to a short talk and let me know what could be clearer.',
    status: 'accepted', team_revision: 1, selected_helper_count: 1,
  }, -4);
  offer(helping, me, 'I can listen after class.', 'accepted', -3);
  reserve(helping, me);
  const mine = post(id(), me, {
    title: 'Set up our club table', category: 'event_help', room_location: 'Student Union Building',
    description: 'Help arrange the display boards and put out flyers before the club fair.',
    points: 15, people_needed: 2,
  }, -2);
  offer(mine, peers[4], 'I can bring tape and set up the boards.', 'pending', -1);
  offer(mine, peers[2], 'I can put out the flyers.', 'pending', -0.75);
  offer(mine, peers[0], 'Happy to help with either task.', 'pending', -0.5);
  post(id(), peers[1], {
    title: 'Review practice problems together', category: 'study_help', room_location: 'Academic Quadrangle',
    description: 'Compare approaches to a few practice questions on Python loops.', points: 20,
  }, -0.4);
  post(state.requestId, peers[0], {
    title: state.requestTitle, category: 'delivery', room_location: 'Student Union Building',
    description: 'Bring the rolled poster to the club table. The order is prepaid.',
    delivery_request_details: { pickup_location: 'Campus print shop', dropoff_location: 'Student Union Building' },
  }, -0.25);

  function visibleOffers() {
    return offers.filter(o => {
      const job = jobs.find(j => j.id === o.request_id)!;
      const peer = belongs(job) ? o.offering_user_id : job.owner_id;
      return !blocked.has(peer) || assignments(job).some(h => other(h) === peer);
    });
  }

  function offerRow(o: DemoRow) {
    const job = jobs.find(j => j.id === o.request_id)!;
    const helper = profiles[o.offering_user_id];
    return { ...o, request_offer_round: job.offer_round, request_points: job.points,
      request_title: job.title, request_status: job.status, request_deadline_at: job.deadline_at,
      has_assignment_history: assignments(job).some(h => h.helper_id === helper.id),
      helper_display_name: helper.display_name, helper_major: helper.major, helper_year: helper.year_of_study,
      helper_campus: helper.is_discoverable ? 'Burnaby' : null, helper_is_sfu_verified: helper.is_sfu_verified };
  }

  function save({ p_request_id: key, p_payload: value }: DemoRow) {
    const existing = key ? findJob(key) : null;
    check(!existing || (belongs(existing) && existing.status === 'open' && active(existing)));
    check(existing || jobs.filter(j => belongs(j) && active(j)).length < 3, 'P0004');
    const count = value.people_needed ?? 1;
    check(Number.isInteger(count) && count > 0 && Number.isInteger(value.points) && value.points > 0);
    check(value.points * count <= state.balance - state.reserved, 'P0002');
    check(Date.parse(value.deadline_at) > now());
    const job = existing ?? post(id(), me, {});
    if (existing && job.points !== value.points) {
      job.offer_round++;
      for (const o of team(job)) if (o.status === 'pending') o.status = 'rejected';
    }
    Object.assign(job, {
      category: value.category, title: value.title, description: value.description,
      room_location: value.room_location, deadline_at: value.deadline_at, is_urgent: !!value.is_urgent,
      points: value.points, people_needed: count, item_size: value.item_size ?? null,
      delivery_request_details: value.category === 'delivery' ? value.details : null,
    });
    // Simulate a reply so a single reviewer can try the poster workflow on a fresh request.
    const helper = peers.find(peer => !blocked.has(peer));
    if (!existing && helper) {
      const reply = offer(job, helper, 'I’m free and can help with this.');
      state.notifyOffer?.(job.id, helper, reply.id);
    }
    return job.id;
  }

  function submit(a: DemoRow) {
    const previous = offers.find(o => o.id === a.p_target_id && o.offering_user_id === me);
    const job = findJob(a.p_action === 'create' ? a.p_target_id : previous?.request_id);
    check(!belongs(job) && active(job) && !blocked.has(job.owner_id));
    check(job.offer_round === a.p_expected_round && job.points === a.p_expected_points);
    if (previous) {
      check(previous.status === 'withdrawn' || (previous.status === 'rejected' && previous.offer_round !== job.offer_round));
      Object.assign(previous, { id: id(), status: 'pending', message: a.p_message, offer_round: job.offer_round, created_at: iso() });
      return previous.id;
    }
    check(!team(job).some(o => o.offering_user_id === me));
    return offer(job, me, a.p_message).id;
  }

  function finish(job: DemoRow, pay: boolean) {
    const pending = assignments(job).filter(h => h.status === 'reserved');
    check(belongs(job) && (!pay || pending.length > 0));
    for (const h of pending) {
      h.status = pay ? 'settled' : 'released';
      state.reserved -= h.amount;
      if (pay) {
        state.balance -= h.amount;
        profiles[h.helper_id].points += h.amount;
        history.unshift({ id: id(), kind: 'request_sent', amount: -h.amount, request_id: job.id, created_at: iso() });
      }
    }
    if (job.team_revision != null) job.team_revision++;
    if (!pay) job.selected_helper_count = 0;
    job.status = pay ? 'completed' : 'cancelled';
    for (const o of team(job)) {
      if (o.status === 'pending' || (!pay && o.status === 'accepted')) o.status = 'rejected';
    }
    return job.id;
  }

  function change(job: DemoRow, a: DemoRow) {
    const action = a.p_action;
    check(job.offer_round === a.p_expected_round && job.points === a.p_expected_points
      && (job.team_revision ?? 0) === a.p_expected_revision);
    check((job.status === 'accepted' || (job.status === 'open' && action === 'add'))
      && belongs(job) === (action !== 'leave'));
    if (action === 'complete' || action === 'cancel') return finish(job, action === 'complete');
    const adding = action === 'add' || action === 'replace';
    const removing = ['replace', 'remove', 'leave'].includes(action);
    check(adding || removing);
    const current = team(job).filter(o => o.offer_round === job.offer_round);
    const incoming = current.find(o => o.id === a.p_offer_id && o.status === 'pending');
    if (adding) {
      check(incoming && active(job) && !blocked.has(incoming.offering_user_id));
      check(removing || job.selected_helper_count < job.people_needed);
      check(removing || state.balance - state.reserved >= job.points, 'P0002');
    }
    if (removing) {
      const target = action === 'replace' ? a.p_replace_id : a.p_offer_id;
      const outgoing = current.find(o => o.id === target && o.status === 'accepted');
      check(outgoing && (belongs(job) || outgoing.offering_user_id === me));
      const hold = assignments(job).find(h => h.status === 'reserved' && h.helper_id === outgoing.offering_user_id);
      check(hold);
      hold.status = 'released';
      hold.returned_to_pool = action !== 'leave';
      if (belongs(job)) state.reserved -= hold.amount;
      outgoing.id = id();
      outgoing.status = action === 'leave' ? 'withdrawn' : 'pending';
      job.selected_helper_count--;
    }
    if (adding && incoming) {
      incoming.status = 'accepted';
      reserve(job, incoming.offering_user_id);
      state.reserved += job.points;
      job.selected_helper_count++;
    }
    if (job.selected_helper_count > 0) {
      job.status = 'accepted';
      job.team_revision = (job.team_revision ?? 0) + 1;
    } else {
      job.status = active(job) ? 'open' : 'expired';
      job.team_revision = null;
      job.offer_round = Math.max(...assignments(job).map(h => h.offer_round)) + 1;
      for (const o of current) if (o.status === 'pending') o.offer_round = job.offer_round;
    }
    return job.id;
  }

  const eligible = (key: string) => holds.filter(h => h.request_id === key && h.status !== 'reserved' && !h.returned_to_pool);
  const context = (h: DemoRow) => ({
    eligible: true, request_id: h.request_id, offer_round: h.offer_round,
    outcome: h.status === 'settled' ? 'completed' : 'cancelled',
    counterparty_id: other(h), counterparty_display_name: profiles[other(h)].display_name,
    counterparty_role: h.poster_id === me ? 'helper' : 'poster',
    my_score: h.my_score, published: h.my_score != null, received_score: h.received_score,
  });

  return ({ name, rpc, method, query, args: a }) => {
    if (!rpc) {
      if (method !== 'GET') return;
      if (name === 'requests') return select(jobs.filter(readable), query);
      if (name === 'request_offers') return select(visibleOffers(), query);
      if (name === 'request_point_reservations') return select(holds, query);
      return;
    }
    switch (name) {
      case 'get_request_feed': {
        const feed = jobs.filter(j => active(j) && !blocked.has(j.owner_id) &&
          (!a.p_category || a.p_category === j.category));
        feed.sort((left, right) => Number(right.is_urgent) - Number(left.is_urgent)
          || right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id));
        return page(feed, a);
      }
      case 'my_pending_offer_counts':
        return a.p_ids.map((key: string) => ({ request_id: key,
          pending_count: visibleOffers().filter(o => o.request_id === key && o.status === 'pending').length }));
      case 'save_my_request': return save(a);
      case 'set_my_request_archived': {
        const job = findJob(a.p_request_id);
        check(belongs(job) && !active(job) && job.status !== 'accepted');
        job.owner_archived_at = a.p_archived ? iso() : null;
        return null;
      }
      case 'reopen_my_request': {
        const job = findJob(a.p_request_id);
        check(belongs(job) && job.offer_round === a.p_expected_round && ['open', 'expired'].includes(job.status));
        check(Date.parse(a.p_deadline) > now());
        for (const o of team(job)) if (o.status === 'pending') o.status = 'rejected';
        Object.assign(job, { status: 'open', offer_round: job.offer_round + 1, deadline_at: a.p_deadline });
        return job.id;
      }
      case 'cancel_my_request_for_round': {
        const job = findJob(a.p_request_id);
        check(job.offer_round === a.p_expected_round && job.status === 'open' && a.p_expected_status === job.status);
        return finish(job, false);
      }
      case 'get_request_offer_page_v6': {
        const rows = visibleOffers().filter(o => a.p_request_id
          ? o.request_id === a.p_request_id : o.offering_user_id === me);
        if (a.p_request_id) rows.sort((l, r) => Number(r.status === 'accepted') - Number(l.status === 'accepted'));
        return page(rows.map(offerRow), a);
      }
      case 'submit_my_request_offer_with_notice': return submit(a);
      case 'decide_request_offer_for_round': {
        const o = visibleOffers().find(row => row.id === a.p_offer_id);
        check(o && o.status === 'pending' && o.offer_round === a.p_expected_round);
        check(a.p_action === (o.offering_user_id === me ? 'withdrawn' : 'rejected'));
        o.status = a.p_action;
        return null;
      }
      case 'change_request_team': return change(findJob(a.p_request_id), a);
      case 'get_request_contact':
      case 'get_request_contact_v3': {
        const job = findJob(a.p_request_id);
        const peer = a.p_other_profile_id;
        check(!blocked.has(peer) && peer !== me && (peer === job.owner_id ||
          team(job).some(o => o.offering_user_id === peer)), '42501');
        const p = profiles[peer];
        return { profile_id: peer, display_name: p.display_name, major: p.major, year_of_study: p.year_of_study,
          campus_display_name: p.is_discoverable ? 'Burnaby' : null,
          ...(name === 'get_request_contact_v3' && { is_sfu_verified: p.is_sfu_verified }) };
      }
      case 'open_request_conversation': {
        const hold = holds.find(h => h.request_id === a.p_request_id && h.offer_round === a.p_offer_round);
        check(hold && !blocked.has(other(hold)), '42501');
        return state.openChat(other(hold));
      }
      case 'get_my_points': return { balance: state.balance, reserved: state.reserved,
        available: state.balance - state.reserved, history: history.slice(0, 5) };
      case 'get_my_points_history': {
        const index = a.p_before_id ? history.findIndex(e => e.id === a.p_before_id) + 1 : 0;
        return history.slice(index, index + 26);
      }
      case 'get_my_referral_code': return 'DECADE0000000000';
      case 'get_request_rating_context': return eligible(a.p_request_id).map(context)[0] ?? null;
      case 'get_my_request_rating_contexts_v2': return page(eligible(a.p_request_id).map(context), a);
      case 'submit_individual_request_rating': {
        const hold = eligible(a.p_request_id).find(h => h.offer_round === a.p_expected_round);
        check(hold && Number.isInteger(a.p_score) && a.p_score >= 1 && a.p_score <= 5);
        check(hold.my_score == null, '23505');
        hold.my_score = a.p_score;
        return null;
      }
      case 'get_profile_rating_summary': {
        const peer = a.p_profile_id;
        const mine = peer === me;
        const recorded = holds.filter(h => mine ? h.received_score != null : other(h) === peer && h.my_score != null);
        const scores = recorded.map(h => mine ? h.received_score : h.my_score);
        const prior = mine ? [] : [5, 4, 5];
        const total = [...prior, ...scores];
        return { profile_id: peer, rating_count: total.length,
          rater_count: prior.length + new Set(recorded.map(h => mine ? other(h) : me)).size,
          average_score: total.length ? total.reduce((sum, x) => sum + x, 0) / total.length : null };
      }
    }
  };
}
