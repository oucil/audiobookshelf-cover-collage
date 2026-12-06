/* Copyright (C) 2026 Kevin Farley. SPDX-License-Identifier: AGPL-3.0-or-later */
// ABS pages sessions by descending updatedAt. Its listening day can differ from that date.
export async function rangeHistory(api, first, size, from, through, progress, localDay, signal, notify, coversFilter) {
  if (from === '0001-01-01' || first.numPages <= 3 || !Number.isSafeInteger(first.total)) return null;
  const response = await api('me/listening-stats', signal);
  if (!response.ok) return null;
  const stats = await response.json();
  if (!stats?.days || !stats.items || !Array.isArray(progress)) return null;
  const inRange = day => day >= from && day <= through;
  const totals = new Map(Object.entries(stats.days).filter(([day, seconds]) => inRange(day) && seconds > 0));
  const years = Object.keys(stats.days).filter(day => stats.days[day] > 0).map(day => day.slice(0, 4));
  const sessions = new Map();
  const itemSeconds = new Map();
  const daySeconds = new Map();
  const list = 'me/listening-sessions?itemsPerPage=';
  const stamps = new Map([[0, first.sessions[0]?.updatedAt]]);
  let fetched = first.sessions.length;
  // Find the first page whose first row predates a bound, using just one row per probe.
  async function boundary(cutoff) {
    let lo = 0, hi = first.numPages;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (!stamps.has(mid)) {
        const res = await api(list + '1&page=' + mid * size, signal);
        if (!res.ok) return null;
        const probe = await res.json();
        if (probe.total !== first.total || !Array.isArray(probe.sessions)) return null;
        stamps.set(mid, probe.sessions[0]?.updatedAt);
        fetched += probe.sessions.length;
      }
      const stamp = stamps.get(mid);
      if (!Number.isFinite(stamp)) return null;
      if (stamp >= cutoff) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  if (totals.size) {
    notify('Locating sessions for the selected dates…');
    const dayMs = 86400000;
    const after = await boundary(Date.parse(through) + 2 * dayMs);
    const before = await boundary(Date.parse(from) - dayMs);
    if (after === null || before === null) return null;
    const start = Math.max(0, after - 1);
    const began = performance.now();
    for (let page = start; page < before; page++) {
      let data = first;
      if (page !== 0) {
        const res = await api(list + size + '&page=' + page, signal);
        if (!res.ok) return null;
        data = await res.json();
        if (data.total !== first.total || !Array.isArray(data.sessions)) return null;
        fetched += data.sessions.length;
      }
      for (const s of data.sessions) {
        const seconds = Number(s.timeListening);
        if (!inRange(s.date) || !(seconds > 0)) continue;
        if (!s.id || sessions.has(s.id)) return null;
        sessions.set(s.id, s);
        daySeconds.set(s.date, (daySeconds.get(s.date) || 0) + seconds);
        const item = String(s.libraryItemId);
        itemSeconds.set(item, (itemSeconds.get(item) || 0) + seconds);
      }
      const remaining = Math.ceil((performance.now() - began) / (page - start + 1) * (before - page - 1) / 1000);
      notify(sessions.size.toLocaleString() + ' timed sessions in range · ' + fetched.toLocaleString() +
        ' session records fetched' + (page + 1 < before ? ' · about ' + remaining + ' sec left for these pages' : ''));
    }
  }
  // Include every media type in this check, as the native day totals also include podcasts.
  if (totals.size !== daySeconds.size || [...totals].some(([day, n]) => Math.abs((daySeconds.get(day) ?? -1) - Number(n)) > .001)) return null;
  const candidates = new Set();
  for (const s of sessions.values()) if (s.mediaType === 'book') candidates.add(s.libraryItemId || null);
  for (const p of progress) {
    if (!p.episodeId && (!p.mediaItemType || p.mediaItemType === 'book') &&
        (inRange(localDay(p.startedAt)) || (p.isFinished && inRange(localDay(p.finishedAt))))) {
      candidates.add(p.libraryItemId || null);
    }
  }
  // All earlier positions for a candidate matter when its start or completion must be inferred.
  // If the window accounts for its lifetime seconds, we already have all its timed sessions.
  const recordedFinishes = new Set(progress.filter(p => !p.episodeId && p.isFinished && localDay(p.finishedAt))
    .map(p => p.libraryItemId).filter(Boolean));
  const more = [...candidates].filter(item => {
    if (coversFilter?.match === 'finished' && recordedFinishes.has(item)) return false;
    if (coversFilter?.match === 'activity' && coversFilter.preference === 'started') return false;
    return Number(stats.items[String(item)]?.timeListening || 0) > (itemSeconds.get(String(item)) || 0) + .001;
  });
  for (const [index, item] of more.entries()) {
    if (!item || !/^[\w-]+$/.test(item)) return null;
    let pages = 1, total = 0;
    const seen = new Set();
    for (let page = 0; page < pages; page++) {
      const res = await api('me/item/listening-sessions/' + encodeURIComponent(item) + '?itemsPerPage=' + size + '&page=' + page, signal);
      if (!res.ok) return null;
      const data = await res.json();
      if (!Number.isSafeInteger(data.numPages) || data.numPages < 0 || !Array.isArray(data.sessions)) return null;
      pages = data.numPages;
      fetched += data.sessions.length;
      for (const s of data.sessions) {
        const seconds = Number(s.timeListening);
        if (!(seconds > 0)) continue;
        if (!s.id || seen.has(s.id)) return null;
        seen.add(s.id);
        total += seconds;
        if (s.date <= through) sessions.set(s.id, s);
      }
      notify('Checking book histories · ' + (index + 1) + ' of ' + more.length +
        ' books · ' + fetched.toLocaleString() + ' session records fetched');
    }
    if (Math.abs(total - Number(stats.items[item].timeListening)) > .001) return null;
  }
  return { sessions: sessions.values(), years, fetched };
}
