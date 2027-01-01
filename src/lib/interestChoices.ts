import catalog from '@/constants/interest-catalog.json';
import type { Interest } from '@/types';

const categories = [...catalog.map(({ id, label }) => ({ id, label })), { id: 'other', label: 'More interests' }];
const categoryBySlug = new Map(catalog.flatMap(group => group.interests.map(item => [item.slug, group.id] as const)));

type InterestGroup = { id: string; label: string; interests: Interest[] };

export function groupInterestChoices(interests: Interest[]) {
  const byId = new Map<string, Interest>();
  const groups = new Map<string, InterestGroup>(categories.map(group => [group.id, { ...group, interests: [] }]));
  for (const interest of interests) {
    byId.set(interest.id, interest);
    if (interest.isActive) groups.get(categoryBySlug.get(interest.slug) ?? 'other')?.interests.push(interest);
  }
  const active = [...groups.values()].filter(group => group.interests.length);
  for (const group of active) group.interests.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return { byId, categories: active };
}

export function filterInterestChoices(groups: InterestGroup[], query: string, category: string) {
  const visible = category === 'all' ? groups : groups.filter(group => group.id === category);
  if (!query.trim()) return visible;
  const terms = query.trim().toLocaleLowerCase().split(/\s+/);
  return visible.map(group => ({
    ...group,
    interests: group.interests.filter(interest => {
      const searchable = `${interest.displayName} ${interest.slug.replace(/-/g, ' ')} ${group.label}`.toLocaleLowerCase();
      return terms.every(term => searchable.includes(term));
    }),
  })).filter(group => group.interests.length > 0);
}

// Keep saved selections visible even if an option is retired from the catalog.
export function mergeInterestChoices(available: Interest[], saved: Interest[]) {
  return [...new Map([...saved, ...available].map(interest => [interest.id, interest])).values()];
}
