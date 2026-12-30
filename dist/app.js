import {
  flowValue,
  matrixFor,
  statsFor,
  netRate,
  partnersFor,
  routeSeries,
} from './model.mjs?v=2859a91a6622';
import { createMapNavigation } from './map-navigation.mjs?v=3b8eaaaa3582';
const $ = (id) => document.getElementById(id);
const numberFormat = new Intl.NumberFormat('en-GB');
const fmt = (n) => numberFormat.format(Math.round(n));
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
const decimal = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(1);
const pct = (part, whole) => ((100 * part) / whole).toFixed(1) + '%';
const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const palette = [
  '#448dbd',
  '#5b9c78',
  '#bc8861',
  '#8b80ab',
  '#9ca556',
  '#4c99a2',
  '#a47e8e',
  '#627ca3',
  '#8b9e91',
  '#b69b70',
];
const state = {
  area: '751',
  year: null,
  age: 0,
  sex: 0,
  view: 'flows',
  direction: 'out',
  unit: 'count',
};
let manifest,
  summaries,
  current,
  matrix,
  selected = 0,
  renderId = 0,
  mapNavigation,
  routeRenderId = 0;
const yearCache = new Map(),
  routeCache = new Map();
let lastNetwork;
const name = (i) => manifest.areas[i].english;
const ageName = () =>
  state.age ? 'ages ' + manifest.ages[state.age - 1].replace('-', '–') : 'all ages';
const sexName = () => ['everyone', 'men', 'women'][state.sex];
const scope = () => `${state.year} · ${ageName()} · ${sexName()}`;
const metric = (row, unit = state.unit) => (unit === 'rate' ? netRate(...row) : row[0] - row[1]);
const getSummary = (year = state.year, age = state.age) => summaries[year][state.sex][age];
async function getJSON(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Could not load ${path} (${response.status})`);
  return response.json();
}
function getYear(year) {
  // Retain a pending first load through startup. render() evicts a failed load
  // so an explicit retry can request it again.
  if (!yearCache.has(year)) yearCache.set(year, getJSON(`data/${year}.json`));
  return yearCache.get(year);
}
function checkedNetwork(data) {
  const { year, age, sex } = state;
  if (data?.year !== year || !Array.isArray(data.flows) || !Array.isArray(data.communities))
    throw new Error(`Invalid annual network for ${year}`);
  // Only these three filters change the matrix. Reuse it for tabs, direction
  // changes and exploration of neighbouring municipalities.
  if (lastNetwork?.data === data && lastNetwork.age === age && lastNetwork.sex === sex)
    return lastNetwork.matrix;
  const matrix = matrixFor(data.flows, manifest.areas.length, age, sex);
  const rows = getSummary(),
    groups = data.communities[sex][age];
  if (
    rows.length !== matrix.length ||
    groups.membership.length !== rows.length ||
    rows.some(([arrivals, departures], i) => {
      const stats = statsFor(matrix, i);
      return stats.incoming !== arrivals || stats.outgoing !== departures;
    })
  )
    throw new Error('Annual network and summary disagree');
  lastNetwork = { data, age, sex, matrix };
  return matrix;
}
function getRoutes(code) {
  if (!routeCache.has(code)) routeCache.set(code, getJSON(`data/routes/${code}.json`));
  return routeCache.get(code);
}
function readHash() {
  if (!manifest) return;
  const h = new URLSearchParams(location.hash.slice(1));
  const candidate = { ...state };
  if (manifest.areas.some((a) => a.code === h.get('area'))) candidate.area = h.get('area');
  for (const [key, valid] of Object.entries({
    year: manifest.years,
    age: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    sex: [0, 1, 2],
  }))
    if (h.has(key) && valid.includes(Number(h.get(key)))) candidate[key] = Number(h.get(key));
  if (['flows', 'balance', 'groups'].includes(h.get('view'))) candidate.view = h.get('view');
  if (['in', 'out'].includes(h.get('direction'))) candidate.direction = h.get('direction');
  if (['count', 'rate'].includes(h.get('unit'))) candidate.unit = h.get('unit');
  Object.assign(state, candidate);
}
function updateHash() {
  const h = new URLSearchParams(Object.entries(state)).toString();
  window.history.replaceState(null, '', '#' + h);
}
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($('toast').hidden = true), 4200);
}
function syncControls() {
  for (const key of ['area', 'year', 'age', 'sex']) $(key).value = state[key];
  $('yearRange').value = state.year;
  $('rangeValue').textContent = state.year;
  $('prevYear').disabled = state.year === manifest.years[0];
  $('nextYear').disabled = state.year === manifest.years.at(-1);
  document.querySelectorAll('[data-view]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.view === state.view));
    b.tabIndex = b.dataset.view === state.view ? 0 : -1;
  });
  $('panel').setAttribute('aria-labelledby', 'tab-' + state.view);
}
// Until a matching annual network is committed, no prior result is actionable.
function setReady(ready) {
  document.body.classList.toggle('awaiting-data', !ready);
  for (const id of ['downloadBtn', 'membershipBtn', 'shareBtn']) $(id).disabled = !ready;
  $('loading').hidden = ready;
  $('groupExport').hidden = !ready || state.view !== 'groups';
}
async function render() {
  const id = ++renderId;
  ++routeRenderId;
  if ($('routeDialog').open) $('routeDialog').close();
  const focus = document.activeElement?.dataset;
  const restore = focus?.direction ? 'direction' : focus?.unit ? 'unit' : focus?.age ? 'age' : null;
  const year = state.year;
  current = null;
  matrix = null;
  if (year < 2008 && state.unit === 'rate') state.unit = 'count';
  syncControls();
  updateHash();
  $('mapTip').hidden = true;
  $('loading').textContent = `Loading ${year}…`;
  $('figuresScope').textContent = `Loading ${year}…`;
  setReady(false);
  try {
    const data = await getYear(year);
    if (id !== renderId) return;
    matrix = checkedNetwork(data);
    selected = manifest.areas.findIndex((a) => a.code === state.area);
    current = data;
    const partners = state.view === 'flows' ? partnersFor(matrix, selected, state.direction) : [];
    renderMap(partners);
    renderInsight(partners);
    renderDetails();
    renderKeyFigures();
    setReady(true);
    if (restore && document.activeElement === document.body)
      document.querySelector(`[data-${restore}="${state[restore]}"]`)?.focus({ preventScroll: true });
  } catch (error) {
    if (id !== renderId) return;
    current = null;
    matrix = null;
    yearCache.delete(year);
    $('figuresScope').textContent = `${year} data unavailable`;
    $('loading').innerHTML =
      `<div><p>Could not load the ${year} data. Retry or choose another year.</p><button class="primary-btn" id="retry">Try again</button></div>`;
    $('retry').onclick = render;
    console.error(error);
  }
}
function chooseArea(i) {
  state.area = manifest.areas[i].code;
  render();
}
function mapFill(i, maximum) {
  if (state.view === 'flows') {
    if (i === selected) return '#123c60';
    const count = state.direction === 'out' ? matrix[selected][i] : matrix[i][selected];
    if (count) return blend('#b8cedc', '#4e92c7', Math.sqrt(count / maximum));
    return '#b8cedc';
  }
  if (state.view === 'groups')
    return palette[current.communities[state.sex][state.age].membership[i] % palette.length];
  const value = metric(getSummary()[i]);
  if (value === null) return '#d3d8d5';
  return blend(
    '#e6eaef',
    value >= 0 ? '#096597' : '#c34825',
    Math.sqrt(Math.min(1, Math.abs(value) / maximum)),
  );
}
function blend(a, b, t) {
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = rgb(a),
    y = rgb(b);
  return (
    '#' +
    x
      .map((v, i) =>
        Math.round(v + (y[i] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
function routePath(i, width) {
  const [from, to] = (state.direction === 'out' ? [selected, i] : [i, selected]).map(
    (index) => manifest.areas[index],
  );
  const dx = to.x - from.x,
    dy = to.y - from.y;
  const path = `M${from.x},${from.y} Q${from.x + dx / 2 + dy * 0.22},${from.y + dy / 2 - dx * 0.22} ${to.x},${to.y}`;
  return `<path class="route-line" d="${path}" stroke-width="${width}" marker-end="url(#arrow)"/>`;
}

// Keep focus feedback on the same geographic frame as the selected filters.
function highlightRow(row) {
  document.querySelector('#land .highlighted')?.classList.remove('highlighted');
  $('previewRoute')?.remove();
  $('mapContent').classList.toggle('inspecting', !!row);
  if (!row) return;
  const i = Number(row.dataset.route ?? row.dataset.place);
  $('land').querySelector(`[data-i="${i}"]`).classList.add('highlighted');
  const area = manifest.areas[i];
  const route = state.view === 'flows' ? routePath(i, 3) : '';
  $('mapContent').insertAdjacentHTML(
    'beforeend',
    `<g id="previewRoute">${route}<circle cx="${area.x}" cy="${area.y}" r="6" /></g>`,
  );
}

function renderMap(partners) {
  highlightRow(null);
  const max =
    state.view === 'balance'
      ? Math.max(...getSummary().map((row) => Math.abs(metric(row) || 0)), 1)
      : partners[0]?.count || 1;
  $('mapHeading').textContent =
    state.view === 'flows'
      ? `${state.direction === 'out' ? 'Leaving' : 'Arriving in'} ${name(selected)}`
      : state.view === 'balance'
        ? 'Net domestic moves'
        : 'Connected groups';
  if (state.view === 'flows')
    $('mapSwitch').innerHTML =
      `<button data-direction="out" aria-pressed="${state.direction === 'out'}">Departures</button><button data-direction="in" aria-pressed="${state.direction === 'in'}">Arrivals</button>`;
  else if (state.view === 'balance')
    $('mapSwitch').innerHTML =
      `<button data-unit="count" aria-pressed="${state.unit === 'count'}">Moves</button><button data-unit="rate" aria-pressed="${state.unit === 'rate'}" ${state.year < 2008 ? 'disabled title="Population denominators begin in 2008"' : ''}>Per 1,000</button>`;
  else $('mapSwitch').innerHTML = '';
  $('mapSwitch').hidden = state.view === 'groups';
  $('land').innerHTML = manifest.areas
    .map(
      (a, i) =>
        `<path class="municipality ${i === selected ? 'selected' : ''}" data-i="${i}" d="${a.path}" fill-rule="evenodd" style="fill:${mapFill(i, max)}"><title>${esc(name(i))}</title></path>`,
    )
    .join('');
  $('routes').innerHTML = partners
    .slice(0, 8)
    .reverse()
    .map((p) => routePath(p.i, 1.4 + 2.6 * Math.sqrt(p.count / max)))
    .join('');
  const labels = [selected];
  const candidates =
    state.view === 'flows'
      ? partners.slice(0, 8).map((p) => p.i)
      : ['751', '851', '461', '561', '400'].map((code) =>
          manifest.areas.findIndex((a) => a.code === code),
        );
  for (const i of candidates)
    if (
      i >= 0 &&
      !labels.includes(i) &&
      labels.every(
        (j) =>
          Math.hypot(
            manifest.areas[i].x - manifest.areas[j].x,
            manifest.areas[i].y - manifest.areas[j].y,
          ) > 70,
      )
    )
      labels.push(i);
  $('points').innerHTML = labels
    .map((i) => {
      const a = manifest.areas[i],
        chosen = i === selected;
      return `<circle cx="${a.x}" cy="${a.y}" data-radius="${chosen ? 5 : 3}" r="${chosen ? 5 : 3}" fill="${chosen || state.view !== 'flows' ? '#0f2a43' : '#c93716'}" stroke="#fff" stroke-width="1.6" pointer-events="none"/><text x="${a.x}" y="${a.y - 11}" data-anchor-x="${a.x}" data-anchor-y="${a.y}" text-anchor="middle" class="map-label ${chosen ? 'selected-label' : ''}">${esc(name(i))}</text>`;
    })
    .join('');
  if (state.view === 'flows')
    $('legend').innerHTML =
      '<span><i class="selected-key"></i>Selected area</span>' +
      (partners.length
        ? `<span><i class="route-key"></i>${partners.length > 8 ? 'Top 8 routes' : 'Routes'} · thicker lines and darker blue mean more moves</span>`
        : '');
  else if (state.view === 'balance')
    $('legend').innerHTML =
      '<span><i style="background:#c34825"></i>Net loss</span><span><i style="background:#e6eaef"></i>Balanced</span><span><i style="background:#096597"></i>Net gain</span>' +
      (state.unit === 'rate' && getSummary().some((row) => metric(row) === null)
        ? '<span><i style="background:#d3d8d5"></i>Rate unavailable</span>'
        : '');
  else $('legend').innerHTML = '<span>Same colour = more closely connected through moves</span>';
  mapNavigation?.refresh();
}
function renderKeyFigures() {
  const rows = getSummary(),
    row = rows[selected];
  $('figuresScope').textContent = scope();
  $('nationalMoves').textContent = fmt(rows.reduce((sum, r) => sum + r[0], 0));
  $('reportArea').textContent = name(selected);
  $('reportYear').textContent = state.year;
  $('keyNet').className = row[0] === row[1] ? '' : row[0] > row[1] ? 'positive' : 'negative';
  $('keyArrivals').textContent = fmt(row[0]);
  $('keyDepartures').textContent = fmt(row[1]);
  $('keyNet').textContent = signed(row[0] - row[1]);
}

function ranking(rows, kind = 'route', limit = 6) {
  const max = Math.max(...rows.map((r) => Math.abs(r.count)), 1);
  const total = state.view === 'flows' ? getSummary()[selected][state.direction === 'out' ? 1 : 0] : 0;
  let rank = 0;
  return `<ol class="rank-list">${rows
    .slice(0, limit)
    .map(({ i, count }, index) => {
      if (!index || count !== rows[index - 1].count) rank = index + 1;
      const share = total ? (count / total < 0.0005 ? '<0.1%' : pct(count, total)) : '';
      const rate = kind === 'place' && state.unit === 'rate';
      const value = kind === 'route' ? fmt(count) : rate ? decimal(count) : signed(count);
      const [incoming, outgoing, population] = getSummary()[i];
      const base = rate
        ? `${signed(incoming - outgoing)} net moves · ${fmt(population)} residents`
        : '';
      const label =
        kind === 'route'
          ? `Inspect connection with ${name(i)}, ${value} ${count === 1 ? 'move' : 'moves'}`
          : `Select ${name(i)}, ${value} ${rate ? 'per 1,000, ' + base : 'net moves'}`;
      return `<li><button data-${kind}="${i}" aria-label="${esc(label)}"${share ? ` aria-description="${esc(share)} of ${state.direction === 'out' ? 'departures' : 'arrivals'}"` : ''}>
      <span class="rank">${rank}</span>
      <span class="rank-name">${esc(name(i))}</span>
      <span class="rank-track"><i class="rank-bar" style="width:${(Math.abs(count) / max) * 100}%"></i></span>
      <strong class="${kind === 'place' ? (count >= 0 ? 'positive' : 'negative') : ''}">${value}</strong>
      ${share ? `<span class="share">${esc(share)}</span>` : ''}
      <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>
      ${base ? `<span class="rank-base">${base}</span>` : ''}
    </button></li>`;
    })
    .join('')}</ol>`;
}

function renderInsight(partners) {
  const row = getSummary()[selected],
    net = row[0] - row[1],
    area = esc(name(selected));
  if (state.view === 'flows') {
    const leaving = state.direction === 'out';
    const first = partners[0],
      total = leaving ? row[1] : row[0];
    const link = leaving ? 'destination' : 'origin',
      direction = leaving ? 'departures' : 'arrivals';
    const story = !first
      ? `No intermunicipal ${direction} were recorded for this selection.`
      : total === 1
        ? `The only ${leaving ? 'departure went to' : 'arrival came from'} <strong>${esc(name(first.i))}</strong>.`
        : `<strong>${pct(first.count, total)}</strong> of ${direction} ${leaving ? 'from' : 'in'} ${area} ${leaving ? 'went to' : 'came from'} <strong>${esc(name(first.i))}</strong>.`;
    $('insight').innerHTML = `<h3>${leaving ? 'Top destinations' : 'Top origins'}</h3><p>${story}</p>
      ${first ? `<div class="columns" aria-hidden="true"><span>Municipality</span><span>Moves</span><span>Share</span></div>${ranking(partners)}` : ''}
      ${partners.length > 6 ? `<details class="all-connections"><summary>All ${partners.length} ${link}s</summary><div>${ranking(partners, 'route', partners.length)}</div></details>` : ''}
      <p class="aside-note">${first ? 'Select a route to compare both directions.' : 'Try a different year or age group.'}</p>`;
  } else if (state.view === 'balance') {
    const rate = state.unit === 'rate',
      value = metric(row);
    const rows = getSummary()
      .map((r, i) => ({ i, count: metric(r) }))
      .filter((r) => r.count !== null)
      .sort((a, b) => b.count - a.count);
    const rank = rows.findIndex((r) => r.count === value) + 1;
    const tied = rank > 0 && rows[rank]?.count === value;
    const headline =
      value === null
        ? area + ' has no rate available'
        : rate
          ? `${decimal(value)} per 1,000`
          : `${signed(value)} net moves`;
    const context = rate ? `${signed(net)} net moves among ${fmt(row[2])} residents. ` : '';
    const story =
      value === null
        ? 'No matching population denominator is available.'
        : `${context}${tied ? 'Tied at rank' : 'Ranks'} <strong>${rank} of ${rows.length}</strong> from highest gain to greatest loss, ${rate ? 'relative to its population' : 'by number of moves'}. This covers domestic migration only.`;
    $('insight').innerHTML = `<h3>${headline}</h3><p>${story}</p>
      <h4 class="section-label">Largest ${rate ? 'relative ' : ''}gains</h4>${ranking(
        rows.filter((r) => r.count > 0),
        'place',
        3,
      )}
      <h4 class="section-label" style="margin-top:18px">Largest ${rate ? 'relative ' : ''}losses</h4>${ranking(rows.filter((r) => r.count < 0).reverse(), 'place', 3)}
      <p class="aside-note">${state.year < 2008 ? 'Per-1,000 rates start in 2008.' : rate ? 'Per 1,000 residents of the same age and sex at 1 January. Small populations can produce large rates.' : 'Switch to “Per 1,000” to account for population size.'}<br>${esc(scope())}</p>`;
  } else {
    const c = current.communities[state.sex][state.age],
      group = c.membership[selected],
      members = c.membership.map((g, i) => (g === group ? i : -1)).filter((i) => i >= 0);
    const total = members.reduce((sum, i) => sum + getSummary()[i][1], 0);
    const inside = members.reduce((sum, i) => sum + members.reduce((n, j) => n + matrix[i][j], 0), 0);
    const connected = members
      .filter((i) => i !== selected)
      .map((i) => ({ i, count: matrix[i][selected] + matrix[selected][i] }))
      .sort((a, b) => b.count - a.count)
      .filter((r) => r.count > 0);
    const title =
      members.length === 1
        ? `${area} forms a group on its own.`
        : `${area} belongs to a group of ${members.length} places.`;
    const story = total
      ? `<strong>${pct(inside, total)}</strong> of departures from this group stay within it.`
      : 'There were no departures from this group, so an internal share cannot be calculated.';
    $('insight').innerHTML =
      `<h3><span class="group-swatch" style="background:${palette[group % palette.length]}"></span>${title}</h3><p>${story}</p>
      <div class="stats"><div class="stat"><span>Moves within group</span><strong>${fmt(inside)}</strong></div><div class="stat"><span>Groups nationwide</span><strong>${new Set(c.membership).size}</strong></div></div>
      ${connected.length ? `<h4 class="section-label">Strongest links with ${area}</h4>${ranking(connected, 'route', 4)}` : ''}
      ${members.length > 1 ? `<details><summary>See all ${members.length} places in this group</summary><p class="group-members">${members.map((i) => `<button data-place="${i}">${esc(name(i))}</button>`).join(' · ')}</p></details>` : ''}
      <p class="aside-note">${esc(scope())}<br>These exploratory groups depend on the selected moves and the algorithm’s starting seed. Compare members across years as the colours can change.</p>`;
  }
}
function chartMarkup(values, years, selectedYear = state.year, interactive = true) {
  const W = 560,
    H = 215,
    left = 62,
    right = 14,
    top = 16,
    bottom = 37,
    plotW = W - left - right,
    plotH = H - top - bottom;
  const lo = Math.min(0, ...values),
    hi = Math.max(0, ...values),
    span = hi - lo || 1,
    pad = span * 0.12;
  const y = (v) => top + ((hi + pad - v) / (span + 2 * pad)) * plotH,
    step = plotW / values.length;
  const compact = (n) =>
    Math.abs(n) >= 1000
      ? (n / 1000).toFixed(Math.abs(n) >= 10000 ? 0 : 1) + 'k'
      : String(Math.round(n));
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Net domestic moves by year. Exact values are in the table below.">`;
  for (const v of [...new Set([lo, 0, hi])])
    svg += `<line class="${v === 0 ? 'zero' : 'grid'}" x1="${left}" x2="${W - right}" y1="${y(v)}" y2="${y(v)}"/><text x="${left - 8}" y="${y(v) + 3}" text-anchor="end">${compact(v)}</text>`;
  svg += values
    .map((v, i) => {
      const x = left + step * i + step * 0.2,
        width = step * 0.6;
      return `<rect ${interactive ? `data-year="${years[i]}" style="cursor:pointer"` : ''} x="${x}" y="${Math.min(y(0), y(v))}" width="${width}" height="${Math.max(1, Math.abs(y(v) - y(0)))}" rx="2" fill="${v >= 0 ? '#236fa6' : '#cb5b36'}" ${years[i] === selectedYear ? 'stroke="#0f2a43" stroke-width="1.5"' : ''}><title>${years[i]}: ${signed(v)} net moves</title></rect>${i === 0 || i === values.length - 1 || (i % 5 === 4 && i < values.length - 3) ? `<text x="${i === values.length - 1 ? W - right : x + width / 2}" y="${H - 6}" text-anchor="${i === values.length - 1 ? 'end' : 'middle'}">${years[i]}</text>` : ''}`;
    })
    .join('');
  return svg + '</svg>';
}
function renderDetails() {
  const years = manifest.years,
    values = years.map((y) => {
      const r = getSummary(y)[selected];
      return r[0] - r[1];
    });
  $('trendTitle').textContent = name(selected) + ' over time';
  $('trendSubtitle').textContent = `${ageName()} · ${sexName()} · counts, ${period()}`;
  $('trendChart').innerHTML = chartMarkup(values, years);
  const best = values.indexOf(Math.max(...values)),
    worst = values.indexOf(Math.min(...values));
  $('trendText').innerHTML =
    `The highest balance was <strong>${signed(values[best])} in ${years[best]}</strong>. The lowest was <strong>${signed(values[worst])} in ${years[worst]}</strong>. Click a bar to explore that year.`;
  $('trendTable').innerHTML =
    '<table><thead><tr><th>Year</th><th>Arrivals</th><th>Departures</th><th>Net</th></tr></thead><tbody>' +
    years
      .map((y) => {
        const r = getSummary(y)[selected];
        return `<tr><th scope="row">${y}</th><td>${fmt(r[0])}</td><td>${fmt(r[1])}</td><td>${signed(r[0] - r[1])}</td></tr>`;
      })
      .join('') +
    '</tbody></table>';
  $('ageTitle').textContent = 'Net moves by age';
  $('ageYear').textContent = state.year;
  const vals = manifest.ages.map((_, i) => {
      const r = getSummary(state.year, i + 1)[selected];
      return r[0] - r[1];
    }),
    max = Math.max(...vals.map(Math.abs), 1);
  $('ageChart').innerHTML = vals
    .map((v, i) => {
      const width = (Math.abs(v) / max) * 48;
      return `<button class="age-row" data-age="${i + 1}" aria-pressed="${state.age === i + 1}" aria-label="Explore ages ${esc(manifest.ages[i])}: ${signed(v)} net moves"><span class="age-label">${manifest.ages[i].replace('-', '–')}</span><span class="age-track"><i class="age-fill" style="left:${v < 0 ? 50 - width : 50}%;width:${width}%;background:${v >= 0 ? '#236fa6' : '#cb5b36'}"></i></span><span class="age-value ${v >= 0 ? 'positive' : 'negative'}">${signed(v)}</span></button>`;
    })
    .join('');
  $('ageText').innerHTML =
    `In ${state.year}, ${esc(name(selected))} had <strong>${signed(vals[1])} net moves at ages 18–24</strong> and <strong>${signed(vals[3])} at ages 30–39</strong> (${sexName()}). These are different age groups, not the same people followed through life.`;
}
async function openRoute(other) {
  if (!matrix || current?.year !== state.year) return;
  const id = ++routeRenderId,
    origin = selected,
    year = state.year,
    age = state.age,
    sex = state.sex;
  const from = matrix[origin][other],
    to = matrix[other][origin];
  const breakdown = manifest.ages.map((label) => ({ label, f: 0, t: 0 }));
  for (const row of current.flows) {
    const [i, j, band] = row;
    if (i === origin && j === other) breakdown[band].f += flowValue(row, sex);
    if (i === other && j === origin) breakdown[band].t += flowValue(row, sex);
  }
  $('routeBody').innerHTML =
    `<h2 id="routeTitle">${esc(name(origin))} ↔ ${esc(name(other))}</h2><p>${esc(scope())}. A move in one direction is counted separately from a move in the other.</p><div class="stats"><div class="stat"><span>${esc(name(origin))} → ${esc(name(other))}</span><strong>${fmt(from)}</strong></div><div class="stat"><span>${esc(name(other))} → ${esc(name(origin))}</span><strong>${fmt(to)}</strong></div></div><p>The balance for ${esc(name(origin))} on this connection is <strong>${signed(to - from)} moves</strong>.</p><div class="route-ages"><h3>All age groups on this connection · ${year}</h3><table><thead><tr><th>Age</th><th>To ${esc(name(other))}</th><th>To ${esc(name(origin))}</th></tr></thead><tbody>${breakdown.map((r) => `<tr><th scope="row">${r.label}</th><td>${fmt(r.f)}</td><td>${fmt(r.t)}</td></tr>`).join('')}</tbody></table></div><h3>The balance over ${manifest.years.length} years</h3><p>Net moves to ${esc(name(origin))} from ${esc(name(other))}; ${esc(ageName())}, ${sexName()}.</p><div class="chart" id="routeTrend"><p role="status">Loading this connection’s history…</p></div><div id="routeHistoryTable"></div><p><a href="https://www.statbank.dk/FLY66" target="_blank" rel="noopener">Source: Statistics Denmark, FLY66 ↗</a><br>Origin codes ${manifest.areas[origin].code} and ${manifest.areas[other].code}; selected year ${year}.</p><button class="primary-btn" id="exploreOther">Explore ${esc(name(other))} →</button>`;
  $('exploreOther').onclick = () => {
    $('routeDialog').close();
    chooseArea(other);
  };
  $('routeDialog').showModal();
  try {
    const [a, b] = await Promise.all([
      getRoutes(manifest.areas[origin].code),
      getRoutes(manifest.areas[other].code),
    ]);
    if (id !== routeRenderId) return;
    const outgoing = routeSeries(a, other, manifest.years, age, sex),
      incoming = routeSeries(b, origin, manifest.years, age, sex),
      net = incoming.map((v, i) => v - outgoing[i]);
    const yearIndex = manifest.years.indexOf(year);
    if (outgoing[yearIndex] !== from || incoming[yearIndex] !== to) {
      throw new Error('Route history and annual network disagree');
    }
    $('routeTrend').innerHTML = chartMarkup(net, manifest.years, year, false);
    $('routeHistoryTable').innerHTML =
      '<details><summary>Read all route figures</summary><div class="table-scroll"><table><thead><tr><th>Year</th><th>To ' +
      esc(name(other)) +
      '</th><th>To ' +
      esc(name(origin)) +
      '</th><th>Net</th></tr></thead><tbody>' +
      manifest.years
        .map(
          (y, i) =>
            `<tr><th scope="row">${y}</th><td>${fmt(outgoing[i])}</td><td>${fmt(incoming[i])}</td><td>${signed(net[i])}</td></tr>`,
        )
        .join('') +
      '</tbody></table></div></details>';
  } catch (error) {
    if (id !== routeRenderId) return;
    for (const i of [origin, other]) routeCache.delete(manifest.areas[i].code);
    $('routeTrend').innerHTML =
      '<p>Route history could not be loaded. Close and reopen this connection to retry.</p>';
  }
}
function downloadView(memberships = false) {
  if (!matrix || current?.year !== state.year) return;
  let lines;
  const groups = current.communities[state.sex][state.age].membership;
  if (memberships) {
    if (state.view !== 'groups') return;
    lines = [['year', 'age_group', 'sex', 'area_code', 'area', 'group', 'arrivals', 'departures']];
    getSummary().forEach(([arrivals, departures], i) =>
      lines.push([
        state.year,
        ageName(),
        sexName(),
        manifest.areas[i].code,
        name(i),
        groups[i] + 1,
        arrivals,
        departures,
      ]),
    );
  } else if (state.view === 'balance') {
    lines = [
      [
        'year',
        'age_group',
        'sex',
        'area_code',
        'area',
        'arrivals',
        'departures',
        'net_domestic_moves',
        'population_jan_1',
        'net_moves_per_1000',
      ],
    ];
    getSummary().forEach((r, i) =>
      lines.push([
        state.year,
        ageName(),
        sexName(),
        manifest.areas[i].code,
        name(i),
        r[0],
        r[1],
        r[0] - r[1],
        r[2] ?? '',
        netRate(...r) ?? '',
      ]),
    );
  } else {
    lines = [
      [
        'year',
        'age_group',
        'sex',
        'origin_code',
        'origin',
        'destination_code',
        'destination',
        'moves',
        ...(state.view === 'groups' ? ['origin_group', 'destination_group', 'same_group'] : []),
      ],
    ];
    for (let i = 0; i < matrix.length; i++)
      for (let j = 0; j < matrix.length; j++)
        if (
          matrix[i][j] &&
          (state.view !== 'flows' || (state.direction === 'out' ? i === selected : j === selected))
        )
          lines.push([
            state.year,
            ageName(),
            sexName(),
            manifest.areas[i].code,
            name(i),
            manifest.areas[j].code,
            name(j),
            matrix[i][j],
            ...(state.view === 'groups' ? [groups[i] + 1, groups[j] + 1, groups[i] === groups[j]] : []),
          ]);
  }
  const view = memberships
    ? 'memberships'
    : state.view === 'flows'
      ? 'flows-' + state.direction
      : state.view;
  const csv = lines
    .map((row) => row.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(','))
    .join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' })),
    a = document.createElement('a');
  a.href = url;
  a.download = `denmark-in-motion-${view}-${state.area}-${state.year}-age${state.age}-sex${state.sex}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Downloaded this view for the current filters. Source: Statistics Denmark.');
}
// Label sizes stay constant on screen. Fit long place names to the overview
// and suppress secondary labels that would overlap a higher-priority one.
let labelWidths = new WeakMap();
function placeLabels(zoom, scale, offset) {
  const width = $('map').clientWidth;
  const left = (width - (900 * scale) / zoom) / 2 + (offset * scale) / zoom;
  const bounds = [];
  const labels = $('points').querySelectorAll('text');
  for (const label of labels) {
    if (!labelWidths.has(label)) labelWidths.set(label, label.getComputedTextLength() * scale);
  }
  for (const label of labels) {
    const half = labelWidths.get(label) / 2 + 5;
    const px = left + Number(label.dataset.anchorX) * scale;
    const x = zoom === 1 && px >= 0 && px <= width ? Math.max(half, Math.min(width - half, px)) : px;
    const y = Number(label.dataset.anchorY) * scale - 11;
    const overlaps = bounds.some((b) => Math.abs(b.x - x) < half + b.half && Math.abs(b.y - y) < 21);
    label.style.visibility = overlaps ? 'hidden' : '';
    if (overlaps) continue;
    bounds.push({ x, y, half });
    label.setAttribute('x', (x - left) / scale);
    label.setAttribute('y', y / scale);
  }
  $('northSea').style.visibility = left - 54 * scale < 44 ? 'hidden' : '';
}
function attachEvents() {
  for (const control of document.querySelectorAll(
    '[data-view], [data-preset], .filters select, #yearRange',
  ))
    control.disabled = false;
  for (const key of ['area', 'year', 'age', 'sex'])
    $(key).addEventListener('change', (e) => {
      state[key] = key === 'area' ? e.target.value : Number(e.target.value);
      render();
    });
  function stepYear(delta) {
    const next = manifest.years[manifest.years.indexOf(state.year) + delta];
    if (next !== undefined) {
      state.year = next;
      render();
    }
  }
  $('prevYear').onclick = () => stepYear(-1);
  $('nextYear').onclick = () => stepYear(1);
  $('yearRange').addEventListener('input', (e) => {
    $('rangeValue').textContent = e.target.value;
  });
  $('yearRange').addEventListener('change', (e) => {
    state.year = Number(e.target.value);
    render();
  });
  document.querySelectorAll('[data-view]').forEach((button) => {
    button.onclick = () => {
      state.view = button.dataset.view;
      render();
    };
    button.onkeydown = (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const buttons = [...document.querySelectorAll('[data-view]')],
        i = buttons.indexOf(button),
        next = e.key === 'Home' ? 0 : e.key === 'End' ? 2 : (i + (e.key === 'ArrowRight' ? 1 : 2)) % 3;
      buttons[next].focus();
      buttons[next].click();
    };
  });
  $('mapSwitch').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.direction) state.direction = b.dataset.direction;
    if (b.dataset.unit) state.unit = b.dataset.unit;
    render();
  };
  $('land').onclick = (e) => {
    const p = e.target.closest('[data-i]');
    if (matrix && p && Number(p.dataset.i) !== selected) chooseArea(Number(p.dataset.i));
  };
  $('mapStage').addEventListener('pointermove', (e) => {
    if (!matrix || mapNavigation?.interacting || e.pointerType === 'touch') {
      $('mapTip').hidden = true;
      return;
    }
    const p = e.target.closest('[data-i]');
    if (!p) {
      $('mapTip').hidden = true;
      return;
    }
    const i = Number(p.dataset.i),
      r = getSummary()[i];
    let description =
      state.view === 'flows'
        ? `${fmt(state.direction === 'out' ? matrix[selected][i] : matrix[i][selected])} moves ${state.direction === 'out' ? 'from' : 'to'} ${name(selected)}`
        : state.view === 'balance'
          ? `${metric(r) === null ? 'Unavailable' : state.unit === 'rate' ? decimal(metric(r)) : signed(metric(r))} ${state.unit === 'rate' ? 'per 1,000' : 'net moves'}`
          : `${fmt(r[0])} arrivals · ${fmt(r[1])} departures`;
    if (i === selected && state.view === 'flows') description = 'Selected municipality';
    const rect = $('mapStage').getBoundingClientRect();
    $('mapTip').innerHTML = `<strong>${esc(name(i))}</strong>${esc(description)}`;
    $('mapTip').hidden = false;
    $('mapTip').style.left = Math.max(5, Math.min(e.clientX - rect.left + 12, rect.width - 225)) + 'px';
    $('mapTip').style.top = Math.max(4, e.clientY - rect.top - 57) + 'px';
  });
  $('mapStage').addEventListener('pointerleave', () => ($('mapTip').hidden = true));
  document.fonts.ready.then(() => {
    labelWidths = new WeakMap();
    mapNavigation?.refresh();
  });
  mapNavigation = createMapNavigation($('map'), $('mapContent'), {
    onChange: ({ k, scale, x }) => {
      $('mapTip').hidden = true;
      $('zoomBtn').disabled = k >= 31.999;
      $('zoomOutBtn').disabled = k <= 1.0001;
      $('zoomLevel').textContent = k.toFixed(1) + '×';
      $('points')
        .querySelectorAll('circle')
        .forEach((p) => p.setAttribute('r', p.dataset.radius / scale));
      placeLabels(k, scale, x);
    },
  });
  $('zoomBtn').onclick = () => mapNavigation.zoom(1.5);
  $('zoomOutBtn').onclick = () => mapNavigation.zoom(1 / 1.5);
  $('focusMap').onclick = () => mapNavigation.focus(manifest.areas[selected]);
  $('resetZoom').onclick = () => mapNavigation.reset();
  const rankButton = 'button[data-route], button[data-place]';
  for (const event of ['pointerover', 'focusin', 'pointerout', 'focusout']) {
    $('insight').addEventListener(event, (e) => {
      if (e.pointerType === 'touch') return;
      const row = e.target.closest(rankButton);
      if (!row || row.contains(e.relatedTarget)) return;
      highlightRow(event.endsWith('out') ? null : row);
    });
  }
  $('insight').onclick = (e) => {
    const route = e.target.closest('[data-route]'),
      place = e.target.closest('[data-place]');
    if (route) openRoute(Number(route.dataset.route));
    if (place) chooseArea(Number(place.dataset.place));
  };
  $('ageChart').onclick = (e) => {
    const b = e.target.closest('[data-age]');
    if (b) {
      state.age = Number(b.dataset.age);
      render();
    }
  };
  $('trendChart').onclick = (e) => {
    const b = e.target.closest('[data-year]');
    if (b) {
      state.year = Number(b.dataset.year);
      render();
    }
  };
  document.querySelectorAll('[data-preset]').forEach(
    (b) =>
      (b.onclick = () => {
        state.year = manifest.years.at(-1);
        state.sex = 0;
        state.unit = 'count';
        state.view = 'flows';
        state.direction = 'in';
        mapNavigation.reset();
        if (b.dataset.preset === 'young') {
          state.area = '751';
          state.age = 2;
        }
        if (b.dataset.preset === 'thirties') {
          state.area = '101';
          state.age = 4;
          state.direction = 'out';
        }
        if (b.dataset.preset === 'gains') {
          state.area = '336';
          state.age = 0;
          state.view = 'balance';
          state.unit = 'rate';
        }
        render();
        $('explorer').scrollIntoView({
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'start',
        });
      }),
  );
  $('downloadBtn').onclick = () => downloadView();
  $('membershipBtn').onclick = () => downloadView(true);
  $('shareBtn').onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast('Link copied. It includes your current filters.');
    } catch {
      toast('Copy the page URL to share these filters.');
    }
  };
  window.addEventListener('hashchange', () => {
    readHash();
    render();
  });
}
const period = () => `${manifest.years[0]}–${manifest.years.at(-1)}`;
async function init() {
  for (const id of ['aboutBtn', 'methodBtn', 'footerAbout'])
    $(id).onclick = () => $('aboutDialog').showModal();
  document
    .querySelectorAll('[data-close]')
    .forEach((b) => (b.onclick = () => b.closest('dialog').close()));
  document.querySelectorAll('dialog').forEach((d) =>
    d.addEventListener('click', (e) => {
      if (e.target === d) {
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          d.close();
      }
    }),
  );
  try {
    // Start loading the selected network as soon as the manifest identifies it.
    const metadata = getJSON('data/manifest.json').then((data) => {
      manifest = data;
      state.year = manifest.years.at(-1);
      readHash();
      getYear(state.year).catch(() => {}); // render reports failures and supports retry.
      for (const label of document.querySelectorAll('[data-period]')) label.textContent = period();
      document.querySelector('.timeline-start').textContent = manifest.years[0];
    });
    [summaries] = await Promise.all([getJSON('data/summary.json'), metadata]);
    $('area').innerHTML = [...manifest.areas]
      .sort((a, b) => a.english.localeCompare(b.english))
      .map(
        (a) =>
          `<option value="${a.code}">${esc(a.english)}${a.name !== a.english ? ' / ' + esc(a.name) : ''}</option>`,
      )
      .join('');
    $('year').innerHTML = [...manifest.years]
      .reverse()
      .map((y) => `<option>${y}</option>`)
      .join('');
    $('age').insertAdjacentHTML(
      'beforeend',
      manifest.ages
        .map((a, i) => `<option value="${i + 1}">${a.replace('-', '–')} years</option>`)
        .join(''),
    );
    $('yearRange').min = manifest.years[0];
    $('yearRange').max = manifest.years.at(-1);
    const date = (s) =>
      new Date(s.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
    $('freshness').textContent =
      `Migration source updated ${date(manifest.sourceUpdated)} · Snapshot ${date(manifest.fetchedAt)}`;
    $('sourceDates').textContent =
      `Migration table updated ${date(manifest.sourceUpdated)}. Population table updated ${date(manifest.populationUpdated)}. The latest download for this snapshot was on ${date(manifest.fetchedAt)}. The atlas uses a saved snapshot. Source revisions appear after a refresh.`;
    readHash();
    attachEvents();
    await render();
  } catch (error) {
    $('loading').innerHTML =
      '<div><p>The atlas could not be loaded. Check your connection and reload.</p><button class="primary-btn" id="reload">Reload atlas</button></div>';
    $('reload').onclick = () => location.reload();
    console.error(error);
  }
}
init();
