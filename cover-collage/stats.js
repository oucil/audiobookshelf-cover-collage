/* Copyright (C) 2026 Kevin Farley. SPDX-License-Identifier: AGPL-3.0-or-later */
// Intervals are sorted by audio position. Each part of a book contributes once.
function coverage(positions, duration, before) {
  let covered = 0, previousEnd = 0;
  for (const [start, end, day] of positions) {
    if (before && day >= before) continue;
    const right = Math.min(duration, end);
    covered += Math.max(0, right - Math.max(start, previousEnd));
    previousEnd = Math.max(previousEnd, right);
  }
  return covered;
}

export function booksByProgress(books, preference, match, from, countFinished = true) {
  const included = [];
  let unknown = 0, finishedCount = 0;
  for (const book of books) {
    const positions = book.intervals.sort((a, b) => a[0] - b[0]);
    const measurable = book.duration > 0 && positions.length > 0;
    const covered = measurable ? coverage(positions, book.duration) : 0;
    const above95 = measurable && covered * 100 > book.duration * 95;
    // Prefer the recorded finish. Otherwise date the first crossing of 95%.
    let finished = book.finishedInRange;
    if (finished === null && above95) {
      finished = coverage(positions, book.duration, from) * 100 <= book.duration * 95;
    }
    const started = book.startedInRange;
    const dateMatches = { recorded: book.finishedInRange === true, activity: book.hasActivity, started, finished, either: started || finished, both: started && finished };
    const incomplete = !measurable || book.incompletePositions;
    if (!dateMatches[match]) {
      if (finished === null && incomplete && (match === 'finished' || match === 'either' || (match === 'both' && started))) unknown++;
      continue;
    }
    const sessionFraction = measurable ? covered / book.duration : 0;
    const fraction = book.savedFinished ? 1 : Math.max(sessionFraction, incomplete ? book.savedFraction || 0 : 0);
    const qualifies = preference === 'started' || (preference === 'half' ? fraction >= .5 : fraction > .95);
    if (qualifies) {
      included.push(book);
      if (countFinished && finished) finishedCount++;
    }
    else if (incomplete && !book.savedFraction) unknown++;
  }
  return { included, unknown, finishedCount };
}

const dayMs = 86400000;
const monthName = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function duration(seconds) {
  const minutes = Math.round(seconds / 60);
  if (seconds > 0 && !minutes) return '<1m';
  const units = [[Math.floor(minutes / 1440), 'd'], [Math.floor(minutes / 60) % 24, 'h'], [minutes % 60, 'm']];
  return units.filter(([n]) => n).map(([n, unit]) => n + unit).join(' ') || '0m';
}

function activity(days, from, through) {
  const start = Date.parse(from), end = Date.parse(through);
  const length = (end - start) / dayMs + 1;
  const unit = length <= 31 ? 'day' : length <= 120 ? 'week' : length <= 1096 ? 'month' : 'year';
  const bins = [], dates = [];
  let bin;
  for (let stamp = start; stamp <= end; stamp += dayMs) {
    const date = new Date(stamp), iso = date.toISOString().slice(0, 10);
    const seconds = days.get(iso) || 0;
    dates.push({ iso, seconds });
    const period = { day: iso, week: stamp - ((date.getUTCDay() + 6) % 7) * dayMs,
      month: iso.slice(0, 7), year: date.getUTCFullYear() }[unit];
    if (!bin || bin.period !== period) {
      bin = { period, month: monthName.format(date), label: unit === 'year' ? String(period) : unit === 'month' ? monthName.format(date) + ' ' + date.getUTCFullYear() : shortDate.format(date), seconds: 0 };
      bins.push(bin);
    }
    bin.seconds += seconds;
  }
  return { unit, bins, dates };
}

function trendChart(unit, bins) {
  const figure = node('figure', 'trend');
  figure.append(node('figcaption', '', 'Listening by ' + unit));
  const peak = bins.reduce((max, b) => Math.max(max, b.seconds), 0);
  const divisor = peak >= 3600 ? 3600 : 60;
  const maximum = Math.max(1, Math.ceil(peak / divisor));
  figure.append(node('p', 'axis-unit', divisor === 3600 ? 'Hours' : 'Minutes'));
  const plot = node('div', 'plot');
  const axis = node('div', 'axis');
  axis.append(node('span', '', maximum), node('span', '', '0'));
  plot.style.setProperty('--bins', bins.length);
  const bars = node('div', 'bars');
  for (const bin of bins) {
    const column = node('div', 'bar-column');
    const value = node('div', 'bar');
    value.style.height = (100 * bin.seconds / divisor / maximum) + '%';
    column.title = bin.label + ' · ' + duration(bin.seconds);
    column.setAttribute('role', 'img');
    column.setAttribute('aria-label', column.title);
    column.append(value);
    bars.append(column);
  }
  plot.append(axis, bars);
  const ticks = node('div', 'ticks');
  const monthly = unit === 'month';
  if (monthly) ticks.classList.add('monthly');
  const step = monthly ? Math.ceil(bins.length / 13) : Math.max(1, Math.ceil(bins.length / 5));
  for (let i = 0; i < bins.length; i += step) {
    const tick = node('span', '', monthly ? bins[i].month : bins[i].label);
    tick.style.gridColumn = i + 1;
    ticks.append(tick);
  }
  plot.append(ticks);
  figure.append(plot);
  return figure;
}

class CalendarGrid extends HTMLElement {
  connectedCallback() {
    this.observer = new ResizeObserver(() => this.layout());
    this.observer.observe(this);
    this.layout();
  }

  disconnectedCallback() {
    this.observer.disconnect();
  }

  layout() {
    if (!this.clientWidth) return;
    const gutter = parseFloat(getComputedStyle(this).gridTemplateColumns);
    const columns = Math.max(1, Math.min(this.weeks, Math.floor((this.clientWidth - gutter) / 5)));
    if (columns !== this.columns) {
      this.columns = columns;
      this.style.setProperty('--columns-shown', columns);
      const bands = Math.ceil(this.weeks / columns);
      this.style.gridTemplateRows = Array(bands).fill('var(--axis-font) repeat(7, var(--cell))').join(' ');
      for (const label of this.querySelectorAll('.weekday')) label.remove();
      for (let start = 0; start < this.weeks; start += columns) {
        const row = 1 + 8 * (start / columns);
        for (const [offset, name] of [[1, 'Mon'], [3, 'Wed'], [5, 'Fri']]) {
          const label = node('span', 'weekday', name);
          label.style.gridRow = row + offset;
          this.append(label);
        }
      }
      for (const el of this.querySelectorAll('[data-week]')) {
        const week = Number(el.dataset.week);
        el.style.gridColumn = 2 + week % columns;
        el.style.gridRow = 1 + 8 * Math.floor(week / columns) + Number(el.dataset.row);
      }
    }

    // Measure the actual text so print, narrow previews and PNGs share the same ticks.
    const ticks = [...this.querySelectorAll('.calendar-tick')];
    for (const tick of ticks) tick.hidden = false;
    const right = this.getBoundingClientRect().right;
    const bounds = ticks.map(tick => tick.getBoundingClientRect());
    let row, previousRight = 0;
    for (const [i, tick] of ticks.entries()) {
      if (tick.style.gridRow !== row) previousRight = -Infinity;
      row = tick.style.gridRow;
      tick.hidden = bounds[i].left < previousRight + 3 || bounds[i].right > right + .5;
      if (!tick.hidden) previousRight = bounds[i].right;
    }
  }
}
customElements.define('listening-calendar', CalendarGrid);

function calendar(dates) {
  const figure = node('figure', 'calendar');
  figure.append(node('figcaption', '', 'Listening heatmap'));
  const cells = node('listening-calendar', 'days');
  const offset = (new Date(dates[0].iso).getUTCDay() + 6) % 7;
  cells.weeks = Math.ceil((offset + dates.length) / 7);
  cells.style.setProperty('--columns-shown', cells.weeks);
  if (cells.weeks <= 4) cells.style.setProperty('--cell-limit', '36px');
  // Month names sit over the column containing the first, even across New Year.
  // A selection entirely inside one month can use its actual starting date.
  const hasMonthStart = dates.some(day => day.iso.endsWith('-01'));
  for (const [index, day] of dates.entries()) {
    const slot = offset + index, week = Math.floor(slot / 7), weekday = slot % 7;
    if (day.iso.endsWith('-01') || (!hasMonthStart && index === 0)) {
      const date = new Date(day.iso);
      const text = hasMonthStart ? monthName.format(date) : shortDate.format(date);
      const tick = node('span', 'calendar-tick', text);
      tick.dataset.week = week;
      tick.dataset.row = 0;
      tick.title = day.iso;
      cells.append(tick);
    }
    const level = day.seconds ? 1 + [1800, 3600, 7200].filter(threshold => day.seconds >= threshold).length : 0;
    const cell = node('span', 'day level-' + level);
    cell.dataset.week = week;
    cell.dataset.row = weekday + 1;
    cell.title = day.iso + ' · ' + duration(day.seconds);
    cell.setAttribute('role', 'img');
    cell.setAttribute('aria-label', cell.title);
    cells.append(cell);
  }
  figure.append(cells);
  return figure;
}

const formatGenre = /^audio ?book$/i;

// Prefer subject genres, then a format-only list, then missing metadata.
export function genreQuality(genres) {
  if (!Array.isArray(genres)) return 0;
  let quality = 0;
  for (const value of genres) {
    if (typeof value !== 'string' || !value.trim()) continue;
    if (!formatGenre.test(value.trim())) return 2;
    quality = 1;
  }
  return quality;
}

export function renderSummary(books, finishedCount, from, through) {
  const days = new Map(), counts = new Map();
  let missingGenres = 0, formatOnly = 0;
  for (const book of books) {
    for (const [day, seconds] of book.days) days.set(day, (days.get(day) || 0) + seconds);
    const quality = genreQuality(book.genres);
    if (quality === 0) missingGenres++;
    if (quality === 1) formatOnly++;
    const seen = new Set();
    for (const value of book.genres || []) {
      if (typeof value !== 'string') continue;
      const label = value.trim(), key = label.toLowerCase();
      if (!key || formatGenre.test(label) || seen.has(key)) continue;
      seen.add(key);
      const genre = counts.get(key) || { label, count: 0 };
      genre.count++;
      counts.set(key, genre);
    }
  }
  const genres = [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const summary = node('section', 'summary');
  summary.append(node('h2', '', 'Listening Summary'), node('p', 'period', from + ' – ' + through));
  const metrics = node('dl', 'metrics');
  const total = [...days.values()].reduce((a, b) => a + b, 0);
  for (const [label, value, glyph] of [['Items Finished', finishedCount, '▤'], ['Days Listened', days.size, '▦'], ['Time Listened', duration(total), '◷']]) {
    const card = node('div', 'metric');
    const title = node('dt');
    const icon = node('span', 'glyph', glyph);
    icon.setAttribute('aria-hidden', 'true');
    title.append(icon, document.createTextNode(label));
    card.append(title, node('dd', '', value));
    metrics.append(card);
  }
  const { unit, bins, dates } = activity(days, from, through);
  summary.append(metrics, trendChart(unit, bins), calendar(dates));
  const genreSection = node('section', 'genres');
  genreSection.append(node('h3', '', 'Books by genre'));
  for (const genre of genres) {
    const entry = node('div', 'genre');
    const label = node('div', 'genre-label');
    label.append(node('span', '', genre.label), node('strong', '', String(genre.count)));
    const track = node('div', 'track'), fill = node('div', 'genre-bar');
    fill.style.width = (100 * genre.count / genres[0].count) + '%';
    track.append(fill);
    entry.append(label, track);
    genreSection.append(entry);
  }
  const listed = books.length - missingGenres - formatOnly;
  const coverage = [listed + ' of ' + books.length + (books.length === 1 ? ' book' : ' books') + ' with a listed genre'];
  if (formatOnly) coverage.push(formatOnly + ' with only a format label');
  if (missingGenres) coverage.push(missingGenres + ' with no genre data');
  genreSection.append(node('p', 'genre-coverage', coverage.join(' · ')));
  summary.append(genreSection);
  return summary;
}
