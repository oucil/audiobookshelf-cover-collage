/* Copyright (C) 2026 Kevin Farley. SPDX-License-Identifier: AGPL-3.0-or-later */
import { rangeHistory } from './history.js?v=1.0.1';
import { booksByProgress, genreQuality, renderSummary } from './stats.js?v=1.0.1';

const base = new URL('../', import.meta.url);
const form = document.querySelector('#filters');
const dateRange = document.querySelector('#date-range');
const listeningYears = document.querySelector('#listening-years');
const start = document.querySelector('#start');
const end = document.querySelector('#end');
const columns = document.querySelector('#columns');
const coverSize = document.querySelector('#cover-size');
const coverFit = document.querySelector('#cover-fit');
const progress = document.querySelector('#listening-progress');
const dateMatch = document.querySelector('#date-match');
const progressNote = document.querySelector('#progress-note');
const preferenceKey = 'cover-collage.preferences.v1';
const preferenceStatus = document.querySelector('#preference-status');
const theme = document.querySelector('#theme');
const content = document.querySelector('#collage-content');
const savedSelects = [coverSize, coverFit, progress, dateMatch, theme, content];

function applyTheme() {
  document.documentElement.dataset.theme = theme.value;
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).backgroundColor;
}
theme.addEventListener('change', applyTheme);

function restorePreferences() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(preferenceKey));
    for (const select of savedSelects) {
      const value = saved?.[select.id] ?? localStorage.getItem('cover-collage.' + select.id);
      if ([...select.options].some(option => option.value === value)) select.value = value;
    }
  } catch { return; }
  if (!saved) return;
  if (Number.isInteger(saved.columns) && saved.columns >= 1 && saved.columns <= 128) columns.value = saved.columns;
  if (/^year-\d{4}$/.test(saved.range)) {
    const year = saved.range.slice(5);
    listeningYears.append(new Option(year, saved.range));
    listeningYears.hidden = false;
  }
  if ([...dateRange.options].some(option => option.value === saved.range)) dateRange.value = saved.range;
  if (dateRange.value === 'custom') {
    start.value = saved.start || '';
    end.value = saved.end || '';
    if (!start.value || !end.value || end.value < start.value) dateRange.value = 'this-year';
  }
}

document.querySelector('#save-preferences').addEventListener('click', () => {
  end.setCustomValidity(end.value < start.value ? 'Choose an end date on or after the start date.' : '');
  if (!form.reportValidity()) return;
  const settings = { range: dateRange.value, columns: columns.valueAsNumber };
  if (settings.range === 'custom') Object.assign(settings, { start: start.value, end: end.value });
  for (const select of savedSelects) settings[select.id] = select.value;
  try {
    localStorage.setItem(preferenceKey, JSON.stringify(settings));
    preferenceStatus.textContent = 'Preferences saved in this browser.';
  } catch {
    preferenceStatus.textContent = 'This browser could not save your preferences.';
  }
});
form.addEventListener('input', () => { preferenceStatus.textContent = ''; });
const preview = document.querySelector('#preview');
const printButton = document.querySelector('#print-report');
const status = document.querySelector('#status');
const login = document.querySelector('#login');
const download = document.querySelector('#download');
const fullHistoryButton = document.querySelector('#full-history');
const pauseButton = document.querySelector('#pause-build');
const pauseNote = document.querySelector('#paused');
let paused;
let pausedMs = 0;
let active;
let reportInfo;
let refreshing;
let buildNumber = 0;
const consoleTag = '[Cover Collage 1.0.1]';

// Only pass fixed event names, UI choices, durations, counts and numeric HTTP status.
function buildDiagnostics() {
  const id = ++buildNumber;
  const started = performance.now();
  let stage = 'initialization';
  return (event, details = {}, level = 'debug') => {
    console[level](consoleTag, JSON.stringify({ build: id, event, previousStage: stage,
      elapsedMs: Math.round(performance.now() - started), ...details }));
    stage = event;
  };
}

class HttpError extends Error {
  constructor(message, response) {
    super(message);
    this.status = response.status;
  }
}

function failureDetails(error) {
  if (error instanceof HttpError) return { httpStatus: error.status };
  // Native messages and stacks can include request URLs. Report only a known category.
  const categories = ['TypeError', 'RangeError', 'SyntaxError', 'EncodingError', 'SecurityError', 'QuotaExceededError'];
  return { kind: categories.includes(error?.name) ? error.name : 'Error' };
}

class SignInRequired extends Error {}
class UnverifiedDateRange extends Error {}

function resumeBuild() {
  if (paused) {
    pausedMs += performance.now() - paused.start;
    paused.release();
    paused = null;
  }
  status.hidden = false;
  pauseNote.hidden = true;
  pauseButton.textContent = 'Pause';
}

pauseButton.addEventListener('click', () => {
  if (paused) return resumeBuild();
  const state = {start: performance.now()};
  state.wait = new Promise(resolve => { state.release = resolve; });
  paused = state;
  pauseButton.textContent = 'Resume';
  status.hidden = true;
  pauseNote.hidden = false;
});

async function checkpoint(signal) {
  signal.throwIfAborted();
  while (paused) {
    await paused.wait;
    signal.throwIfAborted();
  }
}

function applyPreset() {
  const preset = dateRange.value;
  const today = new Date();
  if (preset === 'all') {
    end.value = localDay(today.getTime());
    start.value = end.value; // Replaced with the first listening date when history arrives.
  } else if (preset === 'this-year' || preset.startsWith('year-')) {
    const year = preset === 'this-year' ? today.getFullYear() : preset.slice(5);
    start.value = year + '-01-01';
    end.value = year + '-12-31';
  } else {
    // Anchor on the local calendar month. UTC arithmetic avoids DST offsets in ISO dates.
    const year = today.getFullYear(), month = today.getMonth();
    start.value = new Date(Date.UTC(year, month - Number(preset), 1)).toISOString().slice(0, 10);
    end.value = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  }
  end.setCustomValidity('');
}

function updateListeningYears(years) {
  const selected = dateRange.value;
  listeningYears.replaceChildren(...[...years].sort().reverse().map(year => new Option(year, 'year-' + year)));
  listeningYears.hidden = !years.size;
  if (selected.startsWith('year-')) dateRange.value = years.has(selected.slice(5)) ? selected : 'custom';
}

function api(path, signal, body) {
  return authenticatedFetch(new URL('api/' + path, base), signal, body);
}

async function authenticatedFetch(url, signal, body) {
  let token = localStorage.getItem('token');
  if (!token) throw new SignInRequired();
  const request = () => fetch(url, {
    mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) }
  });
  await checkpoint(signal);
  let response = await request();
  await checkpoint(signal);
  if (response.status === 401) {
    // Match the web client's refresh-cookie flow. Parallel cover reads share one refresh.
    if (localStorage.getItem('token') === token) {
      refreshing ??= refreshSession(token).finally(() => { refreshing = null; });
      await refreshing;
    }
    token = localStorage.getItem('token');
    if (!token) throw new SignInRequired();
    await checkpoint(signal);
    response = await request();
    await checkpoint(signal);
    if (response.status === 401) throw new SignInRequired();
  }
  return response;
}

async function refreshSession(previous) {
  const response = await fetch(new URL('auth/refresh', base), {
    method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store'
  });
  if (response.status === 401 || response.status === 403) throw new SignInRequired();
  if (!response.ok) throw new HttpError('Audiobookshelf could not refresh the session. Try again.', response);
  const next = (await response.json()).user?.accessToken;
  if (!next) throw new SignInRequired();
  if (localStorage.getItem('token') === previous) localStorage.setItem('token', next);
}

function localDay(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const d = new Date(timestamp);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

async function progressDates(signal) {
  const response = await api('me', signal);
  if (!response.ok) throw new HttpError('Audiobookshelf could not load your book dates. Try again.', response);
  const { mediaProgress } = await response.json();
  if (!Array.isArray(mediaProgress)) throw new Error('Audiobookshelf returned unexpected book dates.');
  return mediaProgress;
}

function indexProgressDates(mediaProgress, books) {
  const dates = new Map();
  const knownItems = new Set([...books.values()].map(book => book.item).filter(Boolean));
  for (const entry of mediaProgress) {
    if (entry.episodeId || (entry.mediaItemType && entry.mediaItemType !== 'book')) continue;
    const position = entry.progress > 0 ? entry.progress : entry.duration > 0 ? entry.currentTime / entry.duration : 0;
    const record = { start: localDay(entry.startedAt), finish: entry.isFinished ? localDay(entry.finishedAt) : '',
      updated: localDay(entry.lastUpdate), fraction: Number.isFinite(position) ? Math.min(1, Math.max(0, position)) : 0 };
    for (const id of [entry.mediaItemId, entry.libraryItemId]) if (id) dates.set(id, record);
    const key = entry.mediaItemId || entry.libraryItemId;
    if (key && entry.duration > 0 && (record.finish || (record.fraction > 0 && record.start)) &&
        !books.has(key) && !knownItems.has(entry.libraryItemId)) {
      books.set(key, { title: 'Untitled book', needsTitle: true, item: entry.libraryItemId, duration: entry.duration,
        time: Infinity, firstDay: record.start || record.finish, days: new Map(), intervals: [] });
      if (entry.libraryItemId) knownItems.add(entry.libraryItemId);
    }
  }
  return dates;
}

async function listenedBooks(from, through, includeStats, needsCoverage, signal, coversFilter, fullScan, trace) {
  const progressOnly = coversFilter?.match === 'recorded' || (coversFilter?.savedOnly && coversFilter.match !== 'activity');
  trace('reading progress', { history: progressOnly ? 'saved progress only' : 'sessions' });
  status.textContent = progressOnly ? 'Loading saved book progress…' : 'Loading listening history… 0 sessions fetched';
  const mediaProgress = await progressDates(signal);
  const earlyYears = new Set([...listeningYears.children].map(option => option.text));
  for (const entry of mediaProgress) {
    if (entry.episodeId || (entry.mediaItemType && entry.mediaItemType !== 'book')) continue;
    for (const stamp of [entry.startedAt, entry.finishedAt]) {
      const day = localDay(stamp);
      if (day) earlyYears.add(day.slice(0, 4));
    }
  }
  if (earlyYears.size) updateListeningYears(earlyYears);
  const books = new Map();
  const sessions = new Set();
  const years = new Set();
  const pageSize = 500;
  let pages = progressOnly ? 0 : 1;
  let fetched = 0;
  const started = performance.now() - pausedMs;
  if (!progressOnly) trace('reading sessions');
  for (let page = 0; page < pages; page++) {
    const response = await api('me/listening-sessions?itemsPerPage=' + pageSize + '&page=' + page, signal);
    if (!response.ok) throw new HttpError('Audiobookshelf could not load your listening history. Try again.', response);
    const data = await response.json();
    if (!Array.isArray(data.sessions) || !Number.isInteger(data.numPages) || data.numPages < 0) {
      throw new Error('Audiobookshelf returned an unexpected listening history.');
    }
    if (page === 0 && !fullScan) {
      const range = await rangeHistory(api, data, pageSize, from, through, mediaProgress, localDay, signal,
        message => { status.textContent = message; }, coversFilter);
      await checkpoint(signal);
      if (range) {
        trace('verified date range', { sessionRowsFetched: range.fetched });
        for (const year of range.years) years.add(year);
        collect(range.sessions);
        break;
      }
      if (coversFilter && from !== '0001-01-01' && data.numPages > 3) throw new UnverifiedDateRange();
    }
    if (!page) {
      const fallback = !fullScan && from !== '0001-01-01' && data.numPages > 3;
      trace('paginating full history', { pages: data.numPages, explicitlyRequested: fullScan, fallback }, fallback ? 'warn' : 'debug');
    }
    pages = data.numPages;
    await checkpoint(signal);
    fetched += data.sessions.length;
    const total = Number.isSafeInteger(data.total) && data.total >= fetched
      ? ' of ' + data.total.toLocaleString() : '';
    const singular = (total ? data.total : fetched) === 1;
    const label = page + 1 < pages ? 'Loading listening history… ' : 'Listening history loaded · ';
    let estimate = '';
    if (page + 1 < pages && total && fetched > 0 && data.total > fetched) {
      const secondsLeft = (performance.now() - pausedMs - started) / 1000 * (data.total - fetched) / fetched;
      const duration = secondsLeft < 5 ? 'under 5 sec' : secondsLeft < 90
        ? 'about ' + Math.round(secondsLeft) + ' sec' : 'about ' + Math.round(secondsLeft / 60) + ' min';
      estimate = ' · ' + duration + ' left to fetch history';
    }
    status.textContent = label + fetched.toLocaleString() + total +
      (singular ? ' session fetched' : ' sessions fetched') + estimate;
    collect(data.sessions);
  }
  if (progressOnly) trace('history read', { sessionRowsFetched: 0 });
  else if (fetched) trace('full pagination complete', { paginatedRows: fetched });
  // A manual finish can have a zero progress duration even for an audiobook.
  // Resolve only relevant, sessionless entries against the standard item metadata.
  const knownItems = new Set([...books.values()].map(book => book.item));
  const unverified = new Map();
  for (const entry of mediaProgress) {
    if (entry.duration > 0 || entry.episodeId || (entry.mediaItemType && entry.mediaItemType !== 'book')) continue;
    const key = entry.mediaItemId || entry.libraryItemId;
    if (!entry.libraryItemId || books.has(key) || knownItems.has(entry.libraryItemId)) continue;
    const startDay = localDay(entry.startedAt), finishDay = entry.isFinished && localDay(entry.finishedAt);
    if (progressOnly && ['finished', 'recorded'].includes(coversFilter.match) &&
        !(finishDay && finishDay >= from && finishDay <= through)) continue;
    if (!finishDay && !(entry.progress > 0)) continue;
    if (![startDay, finishDay].some(day => day && day >= from && day <= through)) continue;
    unverified.set(key, {title:'Untitled book', needsTitle:true, item:entry.libraryItemId, time:Infinity,
      firstDay:startDay || finishDay, days:new Map(), intervals:[]});
  }
  if (unverified.size) {
    await loadBookMetadata([...unverified.values()], includeStats, signal);
    for (const [key, book] of unverified) if (book.duration > 0) books.set(key, book);
  }
  const selected = selectCandidates(books, years, mediaProgress, from, through);
  if (progressOnly) {
    for (const book of selected.books) book.time = Date.parse(book.firstDay);
    for (const entry of mediaProgress) {
      if (entry.episodeId || (entry.mediaItemType && entry.mediaItemType !== 'book')) continue;
      const day = entry.isFinished && localDay(entry.finishedAt);
      if (day) years.add(day.slice(0, 4));
    }
  }
  return selected;

  function collect(rows) {
    for (const s of rows) {
      const seconds = Number(s.timeListening);
      if (s.mediaType !== 'book' || !Number.isFinite(seconds) || seconds <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(s.date)) continue;
      years.add(s.date.slice(0, 4));
      if (s.id && sessions.has(s.id)) continue;
      if (s.id) sessions.add(s.id);
      const title = s.displayTitle || s.mediaMetadata?.title || 'Untitled book';
      const item = s.libraryItemId;
      const key = s.bookId || item || JSON.stringify([title, s.displayAuthor]);
      const time = s.startedAt || 0;
      const book = books.get(key) || { title, item, firstDay: s.date, time: Infinity, days: includeStats ? new Map() : null, intervals: [] };
      books.set(key, book);
      book.item ||= item;
      if (s.date < book.firstDay) book.firstDay = s.date;
      if (s.date > through) continue;
      if (s.date >= from) {
        book.hasActivity = true;
        if (includeStats) book.days.set(s.date, (book.days.get(s.date) || 0) + seconds);
        book.time = Math.min(book.time, time);
      }
      if (!needsCoverage) continue;
      if (Number.isFinite(s.startTime) && Number.isFinite(s.currentTime) && s.currentTime > s.startTime && s.currentTime > 0) {
        book.intervals.push([Math.max(0, s.startTime), s.currentTime, s.date]);
      } else {
        book.incompletePositions = true;
      }
      if (Number.isFinite(s.duration) && s.duration > 0 && time >= (book.durationTime ?? 0)) {
        book.duration = s.duration;
        book.durationTime = time;
      }
      if (includeStats) {
        // Keep the newest useful session snapshot if the library item is unavailable.
        const quality = genreQuality(s.mediaMetadata?.genres);
        if (quality > (book.genreQuality || 0) || (quality && quality === book.genreQuality && time >= book.genreTime)) {
          book.genreQuality = quality;
          book.genres = s.mediaMetadata.genres;
          book.genreTime = time;
        }
      }
    }
  }
}

function selectCandidates(books, years, mediaProgress, from, through) {
  const dates = indexProgressDates(mediaProgress, books);
  const candidates = [];
  let firstDay = through;
  const inRange = day => Boolean(day && day >= from && day <= through);
  for (const [key, book] of books) {
    const record = dates.get(key) || dates.get(book.item);
    const startDay = record?.start || book.firstDay;
    const finishDay = record?.finish;
    for (const day of [startDay, book.firstDay, finishDay]) if (day && day < firstDay) firstDay = day;
    book.savedFinished = Boolean(finishDay && finishDay <= through);
    book.savedFraction = !finishDay && record?.updated && record.updated <= through ? record.fraction : 0;
    if (startDay) years.add(startDay.slice(0, 4));
    if (finishDay) years.add(finishDay.slice(0, 4));
    book.startedInRange = inRange(startDay);
    book.finishedInRange = finishDay ? inRange(finishDay) : null;
    if (book.hasActivity || book.startedInRange || book.finishedInRange) candidates.push(book);
  }
  candidates.sort((a, b) => a.time - b.time || a.title.localeCompare(b.title));
  return { books: candidates, years, firstDay };
}

async function loadBookMetadata(books, includeStats, signal) {
  const pending = books.filter(book => !book.metadataRead && book.item && /^[\w-]+$/.test(book.item));
  function applyMedia(book, media) {
    book.metadataRead = true;
    if (book.needsTitle && media?.metadata?.title) book.title = media.metadata.title;
    const catalogGenres = media?.metadata?.genres;
    if (includeStats && Array.isArray(catalogGenres) && genreQuality(catalogGenres) >= (book.genreQuality || 0)) {
      book.genres = catalogGenres;
    }
    if (Number.isFinite(media?.duration) && media.duration > 0) book.duration ??= media.duration;
  }
  // Saved progress supplies IDs. Resolve their titles together on servers supporting batch reads.
  if (!includeStats && pending.length > 1) {
    while (pending.length > 1) {
      const chunk = pending.slice(-50);
      const response = await api('items/batch/get', signal, {libraryItemIds: [...new Set(chunk.map(book => book.item))]});
      if ([400,403,404,405].includes(response.status)) break;
      if (!response.ok) throw new HttpError('Audiobookshelf could not load book details. Try again.', response);
      const {libraryItems} = await response.json();
      if (!Array.isArray(libraryItems)) break;
      const items = new Map(libraryItems.map(item => [item.id, item.media]));
      for (const book of chunk) applyMedia(book, items.get(book.item));
      pending.splice(-chunk.length);
    }
  }
  async function read() {
    while (pending.length) {
      const book = pending.pop();
      const response = await api('items/' + encodeURIComponent(book.item) + '?expanded=1', signal);
      if ([403, 404].includes(response.status)) { book.metadataRead = true; continue; }
      if (!response.ok) throw new HttpError('Audiobookshelf could not load book details. Try again.', response);
      applyMedia(book, (await response.json()).media);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, read));
}

// A uniform sample across the full cover preserves each colour's share of the artwork.
let colourSample;
function dominantCoverColour(image) {
  const size = 48;
  if (!colourSample) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    colourSample = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!colourSample) return '';
  colourSample.clearRect(0, 0, size, size);
  colourSample.imageSmoothingEnabled = false;
  colourSample.drawImage(image, 0, 0, size, size);
  let pixels;
  try {
    pixels = colourSample.getImageData(0, 0, size, size).data;
  } catch {
    // The browser can permit display of a cover while restricting canvas readback.
    colourSample = null;
    return '';
  }
  const buckets = new Map();
  let largest;
  for (let i = 0; i < pixels.length; i += 4) {
    const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2], alpha = pixels[i + 3];
    if (!alpha) continue;
    // Group nearby RGB shades so small JPEG variations count towards the same colour.
    const key = (red >> 4) * 256 + (green >> 4) * 16 + (blue >> 4);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { weight: 0, red: 0, green: 0, blue: 0 };
      buckets.set(key, bucket);
    }
    bucket.weight += alpha;
    bucket.red += red * alpha;
    bucket.green += green * alpha;
    bucket.blue += blue * alpha;
    if (!largest || bucket.weight > largest.weight) largest = bucket;
  }
  if (!largest) return '';
  const channels = [largest.red, largest.green, largest.blue].map(sum => Math.round(sum / largest.weight));
  return 'rgb(' + channels.join(', ') + ')';
}

async function coverTile(book, size, fit, signal) {
  const tile = document.createElement('div');
  tile.className = 'tile';
  if (book.item && /^[\w-]+$/.test(book.item)) {
    const response = await api('items/' + encodeURIComponent(book.item) + '/cover?width=' + size, signal);
    if (response.ok) {
      const url = URL.createObjectURL(await response.blob());
      const release = () => URL.revokeObjectURL(url);
      if (signal.aborted) { release(); signal.throwIfAborted(); }
      signal.addEventListener('abort', release, { once: true });
      const image = new Image();
      image.alt = book.title;
      image.src = url;
      await image.decode();
      if (fit === 'letterbox' && image.naturalWidth !== image.naturalHeight) {
        tile.style.backgroundColor = dominantCoverColour(image);
      }
      tile.append(image);
      return tile;
    }
    if (![403, 404].includes(response.status)) throw new HttpError('A cover could not be loaded. Try building the collage again.', response);
  }
  tile.classList.add('missing');
  tile.textContent = book.title;
  return tile;
}

function clearResult() {
  fullHistoryButton.hidden = true;
  resumeBuild();
  pauseButton.hidden = true;
  status.classList.remove('loading');
  preview.hidden = download.hidden = login.hidden = printButton.hidden = true;
  preview.replaceChildren();
  reportInfo = null;
}

printButton.addEventListener('click', () => window.print());
window.addEventListener('beforeprint', () => preview.querySelector('listening-calendar')?.layout());
download.addEventListener('click', async () => {
  const info = reportInfo;
  if (!info || download.disabled) return;
  const previous = status.textContent;
  download.disabled = true;
  info.trace('exporting PNG');
  status.textContent = 'Preparing PNG…';
  try {
    const { captureReport } = await import('./capture.js?v=1.0.1');
    info.signal.throwIfAborted();
    const png = await captureReport(preview, info.width, info.auto, info.signal);
    info.signal.throwIfAborted();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(png);
    link.download = 'cover-collage-' + info.from + '_' + info.through + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    status.textContent = previous;
    info.trace('PNG exported', { bytes: png.size });
  } catch (error) {
    if (!info.signal.aborted) {
      info.trace('PNG export failed', failureDetails(error), 'error');
      status.textContent = 'Could not download the PNG. ' + error.message;
    }
  } finally {
    if (reportInfo === info) download.disabled = false;
  }
});

async function build(fullScan = false) {
  end.setCustomValidity(end.value < start.value ? 'Choose an end date on or after the start date.' : '');
  if (!form.reportValidity()) return;
  active?.abort();
  const controller = new AbortController();
  active = controller;
  clearResult();
  pausedMs = 0;
  pauseButton.hidden = false;
  const allTime = dateRange.value === 'all';
  const historyFrom = allTime ? '0001-01-01' : start.value;
  let from = historyFrom;
  const through = end.value, cols = columns.valueAsNumber;
  const selectedSize = coverSize.value, fit = coverFit.value;
  const preference = progress.value, match = dateMatch.value;
  const includeStats = content.value === 'stats';
  const savedOnly = content.value === 'covers' && match !== 'activity';
  const resultMatch = savedOnly && match === 'finished' ? 'recorded' : match;
  const trace = buildDiagnostics();
  trace('build started', { content: content.value, dateMatch: match, progress: preference, columns: cols, size: selectedSize, fit });
  const needsCoverage = includeStats || preference !== 'started' || ['finished', 'either', 'both'].includes(match);
  progressNote.hidden = preference === 'started' && (match === 'activity' || match === 'started');
  status.classList.add('loading');
  status.textContent = includeStats ? 'Loading listening stats for the selected dates…' : 'Finding matching books…';
  try {
    const { books: candidates, years, firstDay } = await listenedBooks(from, through, includeStats, needsCoverage, controller.signal,
      includeStats ? undefined : { match, preference, savedOnly }, fullScan, trace);
    await checkpoint(controller.signal);
    if (allTime) {
      from = firstDay;
      if (dateRange.value === 'all') start.value = from;
    }
    updateListeningYears(years);
    if (!candidates.length) {
      trace('build complete', { covers: 0 });
      status.textContent = content.value === 'covers' && match !== 'activity'
        ? 'No saved audiobook progress matches these dates. Choose “Covers only, include session history” to check individual plays.'
        : 'No books match the selected dates.';
      return;
    }
    trace('filtering books', { candidates: candidates.length });
    if (needsCoverage) {
      const missingDuration = candidates.filter(book => !book.duration && book.intervals.length &&
        (preference !== 'started' || book.finishedInRange === null));
      await loadBookMetadata(missingDuration, includeStats, controller.signal);
    }
    controller.signal.throwIfAborted();
    const { included: books, unknown, finishedCount } = booksByProgress(candidates, preference, resultMatch, historyFrom, includeStats);
    const unknownNote = unknown ? ' · Progress unavailable for ' + unknown + (unknown === 1 ? ' book' : ' books') : '';
    if (!books.length) {
      trace('build complete', { covers: 0, unknownProgress: unknown });
      status.textContent = 'No books match these dates and listening preferences.' + unknownNote;
      return;
    }
    const size = selectedSize === 'auto' ? Math.min(512, Math.floor(16384 / cols)) : Number(selectedSize);
    const width = cols * size;
    if (width > 16384) throw new Error('This collage is ' + width.toLocaleString() + ' px wide. Choose a layout up to 16,384 px wide.');
    const missingTitles = books.filter(book => book.needsTitle);
    if (includeStats || missingTitles.length) {
      trace('reading book metadata');
      await loadBookMetadata(includeStats ? books : missingTitles, includeStats, controller.signal);
      if (missingTitles.length) books.sort((a, b) => a.time - b.time || a.title.localeCompare(b.title));
    }
    trace('loading covers', { covers: books.length });
    const grid = document.createElement('div');
    grid.className = 'covers';
    grid.setAttribute('aria-label', 'Book covers in listening order');
    const slots = books.map((book, index) => {
      if (index % cols === 0) {
        const row = document.createElement('div');
        row.className = 'cover-row';
        grid.append(row);
      }
      const slot = document.createElement('div');
      slot.className = 'tile';
      grid.lastElementChild.append(slot);
      return slot;
    });
    preview.style.setProperty('--columns', cols);
    preview.style.setProperty('--report-width', width + 'px');
    preview.dataset.size = selectedSize;
    preview.dataset.fit = fit;
    preview.append(grid);
    let next = 0, completed = 0, missing = 0;
    async function loadCovers() {
      while (next < books.length) {
        controller.signal.throwIfAborted();
        const index = next++;
        const tile = await coverTile(books[index], size, fit, controller.signal);
        await checkpoint(controller.signal);
        slots[index].replaceWith(tile);
        if (!includeStats) preview.hidden = false;
        if (tile.classList.contains('missing')) missing++;
        status.textContent = 'Preparing covers · ' + (++completed) + ' of ' + books.length;
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, books.length) }, loadCovers));
    await checkpoint(controller.signal);
    if (includeStats) {
      trace('rendering summary');
      preview.append(renderSummary(books, finishedCount, from, through));
    }
    reportInfo = { width, from, through, auto: selectedSize === 'auto', signal: controller.signal, trace };
    preview.hidden = download.hidden = printButton.hidden = download.disabled = false;
    preview.querySelector('listening-calendar')?.layout();
    status.textContent = books.length + (books.length === 1 ? ' book' : ' books') +
      (missing ? ' · ' + missing + ' unavailable cover' + (missing === 1 ? '' : 's') + ' shown by title' : '') + unknownNote;
    trace('build complete', { covers: books.length, unavailableCovers: missing, unknownProgress: unknown });
  } catch (error) {
    if (controller.signal.aborted) {
      trace('build cancelled');
      return;
    }
    controller.abort();
    clearResult();
    if (error instanceof SignInRequired) {
      trace('sign-in required', {}, 'warn');
      updateListeningYears(new Set());
      status.textContent = 'Sign in, then return here to build your collage.';
      login.hidden = false;
    } else if (error instanceof UnverifiedDateRange) {
      trace('date range unverified', {}, 'warn');
      status.textContent = 'Audiobookshelf could not verify every session for these dates. Choose “Recorded finish date in range” for saved finishes, or search the full history.';
      fullHistoryButton.hidden = false;
    } else {
      trace('build failed', failureDetails(error), 'error');
      status.textContent = error.message.startsWith('Audiobookshelf ') || error.message.startsWith('A cover ') ||
        error.message.startsWith('This collage ') || error.message.startsWith('The browser ') ? error.message : 'Could not build the collage. Please try again.';
    }
  } finally {
    if (active === controller) {
      resumeBuild();
      pauseButton.hidden = true;
      status.classList.remove('loading');
    }
  }
}
for (const field of [start, end]) field.addEventListener('input', () => {
  dateRange.value = 'custom';
  end.setCustomValidity('');
});
dateRange.addEventListener('change', () => {
  if (dateRange.value === 'custom') {
    start.focus();
    return;
  }
  applyPreset();
  form.requestSubmit();
});
progress.addEventListener('change', () => {
  progressNote.hidden = progress.value === 'started';
  form.requestSubmit();
});
for (const select of [dateMatch, coverSize, coverFit, content]) select.addEventListener('change', () => form.requestSubmit());
fullHistoryButton.addEventListener('click', () => build(true));
form.addEventListener('submit', event => { event.preventDefault(); build(); });
window.addEventListener('storage', event => {
  if (event.key === 'token' || event.key === null) {
    active?.abort();
    updateListeningYears(new Set());
    clearResult();
    status.textContent = 'Audiobookshelf session changed. Build your collage to continue.';
  }
});
restorePreferences();
const finishedYear = new URL(location.href).searchParams.get('finished-covers');
if (/^[1-9]\d{3}$/.test(finishedYear)) {
  const value = 'year-' + finishedYear;
  if (![...dateRange.options].some(option => option.value === value)) {
    listeningYears.append(new Option(finishedYear, value));
    listeningYears.hidden = false;
  }
  dateRange.value = value;
  dateMatch.value = 'recorded';
  content.value = 'covers';
}
applyTheme();
if (dateRange.value === 'custom' && (!start.value || !end.value)) dateRange.value = 'this-year';
if (dateRange.value !== 'custom') applyPreset();
build();
