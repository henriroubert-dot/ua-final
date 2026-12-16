'use strict';

const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const dateKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfWeek = d => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};
const fmt = d => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' }).format(d);
const fmtLong = d => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
const isoToday = () => dateKey(new Date());
const CONFIG_KEY = 'uaCalendarConfig';
const TRACKER_KEY = 'uaAttendanceTrackerV1';

let weekOffset = 0;
let allEvents = [];
let config = readJson(localStorage.getItem(CONFIG_KEY), {});
let tracker = readJson(localStorage.getItem(TRACKER_KEY), {
  startDate: null,
  attendance: {},
  validatedDays: {},
  archivedEvents: {},
  customFolders: []
});
let activeView = 'scheduleView';
let editingDay = null;
let attendanceDraft = {};

function readJson(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}
function saveTracker() {
  try {
    localStorage.setItem(TRACKER_KEY, JSON.stringify(tracker));
    return true;
  } catch (error) {
    notice('Le stockage local est plein ou indisponible. Les dernières modifications ne sont peut-être pas enregistrées.', true);
    console.error('Erreur de sauvegarde du suivi', error);
    return false;
  }
}
function normalizeText(value = '') {
  return String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
function unescapeIcs(value = '') {
  return String(value).replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}
function parseDate(value, tzid = '') {
  const v = String(value).trim();
  if (/^\d{8}$/.test(v)) return new Date(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8));
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/);
  if (!m) return null;
  if (m[7]) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
  // Les heures TZID flottantes sont interprétées dans le fuseau local du téléphone (France pour l'usage prévu).
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
}
function parsePropertyLine(line) {
  const idx = line.indexOf(':');
  if (idx < 0) return null;
  const left = line.slice(0, idx);
  return {
    key: left.split(';')[0].toUpperCase(),
    params: left,
    value: unescapeIcs(line.slice(idx + 1))
  };
}
function parseIcs(text) {
  const lines = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const unfolded = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && unfolded.length) unfolded[unfolded.length - 1] += line.slice(1);
    else unfolded.push(line);
  }
  const events = [];
  let current = null;
  for (const line of unfolded) {
    if (line === 'BEGIN:VEVENT') { current = {}; continue; }
    if (line === 'END:VEVENT' && current) {
      const start = current.start;
      if (start instanceof Date && !Number.isNaN(start.getTime()) && current.title) {
        const details = extractCourseDetails(current);
        const end = current.end instanceof Date && !Number.isNaN(current.end.getTime()) ? current.end : null;
        const uid = current.uid || `${current.title}|${start.toISOString()}`;
        const id = `${uid}::${start.toISOString()}`;
        const rawText = [current.title, current.description, current.location, current.categories, current.organizer, ...(current.attendees || []), ...(current.extra || [])].filter(Boolean).join('\n');
        const normalized = {
          id,
          uid,
          title: current.title,
          startISO: start.toISOString(),
          endISO: end ? end.toISOString() : null,
          date: dateKey(start),
          location: details.room || current.location || '',
          room: details.room || current.location || '',
          category: details.category || current.categories || '',
          subject: details.subject || current.title,
          semester: details.semester || '',
          group: details.group || '',
          personnel: details.personnel || current.organizer || '',
          remarks: details.remarks || '',
          description: current.description || '',
          rawText,
          durationMinutes: end && end > start ? Math.round((end - start) / 60000) : 0,
          isMpc: isMpcCourse(details.group, rawText),
          isControl: isControlCourse(rawText)
        };
        if (!isExcludedSvtcGroup(normalized.group, rawText)) events.push(normalized);
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const prop = parsePropertyLine(line);
    if (!prop) continue;
    const { key, params, value } = prop;
    if (key === 'DTSTART') {
      const tzid = (params.match(/TZID=([^;:]+)/i) || [])[1] || '';
      current.start = parseDate(value, tzid);
    } else if (key === 'DTEND') {
      const tzid = (params.match(/TZID=([^;:]+)/i) || [])[1] || '';
      current.end = parseDate(value, tzid);
    } else if (key === 'SUMMARY') current.title = value;
    else if (key === 'LOCATION') current.location = value;
    else if (key === 'DESCRIPTION') current.description = value;
    else if (key === 'UID') current.uid = value;
    else if (key === 'CATEGORIES') current.categories = value;
    else if (key === 'ORGANIZER') current.organizer = extractCalendarPerson(params, value);
    else if (key === 'ATTENDEE') {
      current.attendees ||= [];
      current.attendees.push(extractCalendarPerson(params, value));
    } else {
      // Conserve aussi les propriétés propriétaires (X-...) ou supplémentaires du flux ICS.
      current.extra ||= [];
      current.extra.push(`${key}: ${value}`);
    }
  }
  return events.sort((a, b) => new Date(a.startISO) - new Date(b.startISO));
}
function extractCalendarPerson(params, value) {
  const cn = params.match(/CN="?([^";:]+)"?/i);
  if (cn) return cn[1].trim();
  return String(value).replace(/^mailto:/i, '').trim();
}
function extractCourseDetails(event) {
  const source = [event.description || '', event.title || '', event.location || '', ...(event.extra || [])].join('\n');
  const values = {};
  const aliases = {
    categorie: 'category', category: 'category', type: 'category', xtype: 'category', xcategory: 'category',
    salle: 'room', room: 'room', location: 'room', local: 'room', lieu: 'room', xsalle: 'room', xroom: 'room', xlocation: 'room',
    matiere: 'subject', enseignement: 'subject', cours: 'subject', xmatiere: 'subject', xsubject: 'subject',
    semestre: 'semester', semester: 'semester', xsemester: 'semester',
    groupe: 'group', group: 'group', xgroupe: 'group', xgroup: 'group',
    personnel: 'personnel', professeur: 'personnel', enseignant: 'personnel', intervenant: 'personnel', teacher: 'personnel', staff: 'personnel', instructor: 'personnel', xpersonnel: 'personnel', xteacher: 'personnel', xprofesseur: 'personnel',
    remarques: 'remarks', remarque: 'remarks', notes: 'remarks', xremarques: 'remarks'
  };
  const chunks = source.split(/(?:\\n|\n|\r|\/|;|\|)+/);
  for (const chunk of chunks) {
    const match = chunk.trim().match(/^([^:]{2,45})\s*:\s*(.+)$/);
    if (!match) continue;
    const key = normalizeText(match[1]).replace(/[^a-z]/g, '');
    const mapped = aliases[key];
    if (mapped && !values[mapped]) values[mapped] = match[2].trim();
  }
  if (!values.personnel && event.organizer) values.personnel = event.organizer;
  return values;
}
function isExcludedSvtcGroup(group, rawText) {
  const text = normalizeText(`${group || ''} ${rawText || ''}`);
  return /man\s*svtc\s*[ab]\b/.test(text) || /groupe\s*:\s*svtc\s*[ab]\b/.test(text);
}
function isMpcCourse(group, rawText) {
  return /\bmpc\b|mise a niveau scientifique/.test(normalizeText(`${group || ''} ${rawText || ''}`));
}
function isControlCourse(rawText) {
  const text = normalizeText(rawText);
  return /\bcontrole\b|\bdevoir surveille\b|\binterrogation\b|\bevaluation\b|\bpartiel\b|\bds\b/.test(text);
}
function mergeArchive(events) {
  tracker.archivedEvents ||= {};
  for (const event of events) tracker.archivedEvents[event.id] = event;
  saveTracker();
  allEvents = Object.values(tracker.archivedEvents)
    .map(event => ({ ...event, start: new Date(event.startISO), end: event.endISO ? new Date(event.endISO) : null }))
    .filter(event => event.start instanceof Date && !Number.isNaN(event.start.getTime()))
    .sort((a, b) => a.start - b.start);
}
function getTodayEvents() {
  const today = isoToday();
  return allEvents.filter(event => event.date === today).sort((a, b) => a.start - b.start);
}
function getStatus(eventId) {
  const item = tracker.attendance?.[eventId];
  return typeof item === 'string' ? item : item?.status || null;
}
function setStatus(eventId, status, source) {
  tracker.attendance ||= {};
  tracker.attendance[eventId] = { status, source, updatedAt: new Date().toISOString() };
}
function processPastDays() {
  if (!tracker.startDate) return;
  const today = isoToday();
  let changed = false;
  for (const event of allEvents) {
    if (event.date >= tracker.startDate && event.date < today && !getStatus(event.id)) {
      setStatus(event.id, 'absent', 'automatic');
      changed = true;
    }
  }
  if (changed) saveTracker();
}
function getTrackedEvents() {
  if (!tracker.startDate) return [];
  const today = isoToday();
  return allEvents.filter(event => {
    if (event.date < tracker.startDate || event.date > today) return false;
    return Boolean(getStatus(event.id));
  });
}
function formatHours(minutes) {
  const mins = Math.max(0, Math.round(minutes || 0));
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
function sumMinutes(events, status = null) {
  return events.filter(event => !status || getStatus(event.id) === status).reduce((sum, event) => sum + (event.durationMinutes || 0), 0);
}
function getCounts(events) {
  const present = events.filter(event => getStatus(event.id) === 'present').length;
  const absent = events.filter(event => getStatus(event.id) === 'absent').length;
  return { present, absent, total: present + absent };
}
function notice(message, error = false, success = false) {
  const el = $('notice');
  if (!el) return;
  el.textContent = message;
  el.className = `notice${error ? ' error' : success ? ' success' : ''}`;
}
function createElement(tag, className = '', text = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== null) el.textContent = text;
  return el;
}
function appendTag(parent, text, className = 'tag-gray') {
  parent.append(createElement('span', `tag ${className}`, text));
}
function formatTime(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function formatDateShort(date) {
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short' }).format(date).replace('.', '');
}
function renderCourseCard(event) {
  const card = createElement('article', `event${event.isMpc && event.isControl ? ' event-control' : ''}`);
  const time = createElement('div', 'event-time', event.end ? `${formatTime(event.start)} – ${formatTime(event.end)}` : formatTime(event.start));
  const title = createElement('div', 'event-title', event.title);
  card.append(time, title);
  if (event.room) card.append(createElement('div', 'event-place', event.room));
  const flags = createElement('div', 'event-flags');
  if (event.isMpc) appendTag(flags, 'GROUPE MPC', 'tag-blue');
  if (event.isMpc && event.isControl) appendTag(flags, 'CONTRÔLE MPC', 'tag-red');
  const status = getStatus(event.id);
  if (status === 'present') appendTag(flags, 'PRÉSENT', 'tag-green');
  else if (status === 'absent') appendTag(flags, 'ABSENT', 'tag-red');
  if (flags.childElementCount) card.append(flags);

  const details = createElement('details', 'event-details');
  details.append(createElement('summary', '', 'Informations du cours'));
  const grid = createElement('dl', 'detail-grid');
  const items = [
    ['Date', fmtLong(event.start)],
    ['Horaire', event.end ? `${formatTime(event.start)} – ${formatTime(event.end)}` : formatTime(event.start)],
    ['Catégorie', event.category],
    ['Salle', event.room],
    ['Matière', event.subject],
    ['Semestre', event.semester],
    ['Groupe', event.group],
    ['Personnel', event.personnel],
    ['Remarques', event.remarks]
  ];
  for (const [label, value] of items) {
    if (!value) continue;
    const item = createElement('div', 'detail-item');
    item.append(createElement('dt', '', label), createElement('dd', '', value));
    grid.append(item);
  }
  if (!grid.childElementCount && event.description) {
    const item = createElement('div', 'detail-item');
    item.append(createElement('dt', '', 'Description'), createElement('dd', '', event.description));
    grid.append(item);
  }
  details.append(grid);
  card.append(details);
  return card;
}
function renderValidationPanel(section, day, dayEvents) {
  const dayId = dateKey(day);
  if (dayId !== isoToday() || !dayEvents.length) return;
  const panel = createElement('section', 'day-validation');
  const head = createElement('div', 'day-validation-head');
  const titleBlock = createElement('div');
  titleBlock.append(createElement('h3', '', 'Fin des cours'));
  titleBlock.append(createElement('p', '', 'Coche chaque séance à laquelle tu as participé.'));
  head.append(titleBlock);
  const validated = Boolean(tracker.validatedDays?.[dayId]);
  if (validated) appendTag(head, 'JOURNÉE VALIDÉE', 'tag-green');
  panel.append(head);
  if (editingDay === dayId) {
    const list = createElement('div', 'validation-list');
    for (const event of dayEvents) {
      const label = createElement('label', 'validation-item');
      const input = createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(attendanceDraft[event.id]);
      input.addEventListener('change', () => { attendanceDraft[event.id] = input.checked; });
      const text = createElement('span');
      text.append(createElement('strong', '', event.title));
      text.append(createElement('small', '', `${formatTime(event.start)}${event.end ? ` – ${formatTime(event.end)}` : ''}${event.subject && event.subject !== event.title ? ` · ${event.subject}` : ''}`));
      label.append(input, text);
      list.append(label);
    }
    panel.append(list);
    const actions = createElement('div', 'validation-actions');
    const cancel = createElement('button', 'secondary', 'Annuler');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { editingDay = null; render(); });
    const submit = createElement('button', 'primary', 'Valider ma journée');
    submit.type = 'button';
    submit.addEventListener('click', () => validateCurrentDay(dayEvents, dayId));
    actions.append(cancel, submit);
    panel.append(actions);
  } else {
    const actions = createElement('div', 'validation-actions');
    const button = createElement('button', 'primary', validated ? 'Modifier mes présences' : 'Cours finis – valider mes présences');
    button.type = 'button';
    button.addEventListener('click', () => {
      if (!tracker.startDate || dayId < tracker.startDate) tracker.startDate = dayId;
      attendanceDraft = {};
      for (const event of dayEvents) attendanceDraft[event.id] = getStatus(event.id) === 'present';
      editingDay = dayId;
      saveTracker();
      render();
    });
    actions.append(button);
    if (validated) {
      const summary = createElement('p', 'muted', 'Tu peux encore modifier les cases aujourd’hui. Les corrections des journées passées se font dans Historique.');
      panel.append(summary);
    }
    panel.append(actions);
  }
  section.append(panel);
}
function validateCurrentDay(dayEvents, dayId) {
  if (dayId !== isoToday()) {
    notice('La validation quotidienne est réservée à la journée en cours.', true);
    return;
  }
  if (!tracker.startDate || dayId < tracker.startDate) tracker.startDate = dayId;
  for (const event of dayEvents) setStatus(event.id, attendanceDraft[event.id] ? 'present' : 'absent', 'daily-validation');
  tracker.validatedDays ||= {};
  tracker.validatedDays[dayId] = { validatedAt: new Date().toISOString() };
  saveTracker();
  editingDay = null;
  render();
  notice('Présences enregistrées. Les séances non cochées sont comptées comme absences.', false, true);
}
function renderSchedule() {
  const monday = startOfWeek(new Date());
  monday.setDate(monday.getDate() + weekOffset * 7);
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  $('weekTitle').textContent = weekOffset === 0 ? 'Cette semaine' : weekOffset === 1 ? 'Semaine prochaine' : weekOffset === -1 ? 'Semaine précédente' : `Semaine du ${fmt(monday)}`;
  $('weekRange').textContent = `${fmt(monday)} – ${fmt(sunday)}`;
  $('days').replaceChildren();
  for (let i = 0; i < 7; i++) {
    const day = new Date(monday);
    day.setDate(day.getDate() + i);
    const dayId = dateKey(day);
    const dayEvents = allEvents.filter(event => event.date === dayId).sort((a, b) => a.start - b.start);
    const section = createElement('article', `day${dayId === isoToday() ? ' today-day' : ''}`);
    const head = createElement('div', 'day-head');
    head.append(createElement('h2', '', new Intl.DateTimeFormat('fr-FR', { weekday: 'long' }).format(day)));
    const dateWrap = createElement('div');
    dateWrap.style.display = 'flex';
    dateWrap.style.alignItems = 'center';
    dateWrap.style.gap = '7px';
    dateWrap.append(createElement('span', '', fmt(day)));
    if (dayId === isoToday()) dateWrap.append(createElement('span', 'day-date-tag', 'AUJOURD’HUI'));
    head.append(dateWrap);
    section.append(head);
    if (!dayEvents.length) section.append(createElement('div', 'empty', 'Aucun cours prévu'));
    for (const event of dayEvents) section.append(renderCourseCard(event));
    renderValidationPanel(section, day, dayEvents);
    $('days').append(section);
  }
}
function renderStats() {
  const tracked = getTrackedEvents();
  const counts = getCounts(tracked);
  const totalMinutes = sumMinutes(tracked);
  const presentMinutes = sumMinutes(tracked, 'present');
  const absentMinutes = sumMinutes(tracked, 'absent');
  $('statsSummary').replaceChildren();
  const cards = [
    { number: `${counts.present} / ${counts.total}`, label: 'Présences', note: 'Séances suivies sur les séances comptabilisées', color: 'green' },
    { number: String(counts.absent), label: 'Cours manqués', note: 'Séances comptées comme absences', color: 'red' },
    { number: `${formatHours(presentMinutes)} / ${formatHours(totalMinutes)}`, label: 'Heures suivies', note: `${formatHours(absentMinutes)} d’absence`, color: 'green' }
  ];
  for (const cardData of cards) {
    const card = createElement('div', 'stat-card');
    card.append(createElement('div', `stat-number ${cardData.color}`, cardData.number));
    card.append(createElement('div', 'stat-label', cardData.label));
    card.append(createElement('div', 'stat-note', cardData.note));
    $('statsSummary').append(card);
  }
  $('trackingStartLabel').textContent = tracker.startDate ? `Suivi commencé le ${fmtLong(new Date(`${tracker.startDate}T12:00:00`))}.` : 'Le suivi commencera à ta première validation.';
}
function renderHistory() {
  renderStats();
  const filter = $('historyFilter').value;
  const events = getTrackedEvents().sort((a, b) => b.start - a.start).filter(event => filter === 'all' || getStatus(event.id) === filter);
  const list = $('historyList');
  list.replaceChildren();
  if (!events.length) {
    list.append(createElement('div', 'empty-panel', tracker.startDate ? 'Aucune séance ne correspond à ce filtre pour le moment.' : 'Valide ta première journée pour commencer ton historique.'));
    return;
  }
  for (const event of events) {
    const entry = createElement('article', 'history-entry');
    const main = createElement('div', 'history-main');
    const left = createElement('div');
    left.append(createElement('strong', '', event.title));
    left.append(createElement('div', 'history-meta', `${fmtLong(event.start)} · ${formatTime(event.start)}${event.end ? ` – ${formatTime(event.end)}` : ''}`));
    if (event.subject && event.subject !== event.title) left.append(createElement('div', 'history-meta', event.subject));
    main.append(left);
    appendTag(main, getStatus(event.id) === 'present' ? 'PRÉSENT' : 'ABSENT', getStatus(event.id) === 'present' ? 'tag-green' : 'tag-red');
    entry.append(main);
    const bottom = createElement('div', 'history-controls');
    const state = tracker.attendance?.[event.id];
    const source = typeof state === 'object' ? state.source : '';
    const sourceText = source === 'automatic' ? 'Absence automatique (journée non validée)' : source === 'manual' ? 'Correction manuelle' : 'Validation quotidienne';
    bottom.append(createElement('label', '', sourceText));
    const select = createElement('select');
    select.setAttribute('aria-label', `Corriger le statut de ${event.title}`);
    for (const [value, labelText] of [['present', 'Présent'], ['absent', 'Absent']]) {
      const option = createElement('option', '', labelText);
      option.value = value;
      option.selected = getStatus(event.id) === value;
      select.append(option);
    }
    select.addEventListener('change', () => {
      setStatus(event.id, select.value, 'manual');
      saveTracker();
      renderHistory();
      if (activeView === 'scheduleView') renderSchedule();
    });
    bottom.append(select);
    entry.append(bottom);
    list.append(entry);
  }
}
function getSearchText(event) {
  return normalizeText([event.title, event.subject, event.category, event.room, event.semester, event.group, event.personnel, event.remarks, event.description, event.rawText].join(' '));
}
function matchesFolder(event, field, value) {
  const needle = normalizeText(value);
  if (!needle) return false;
  if (field === 'all') return getSearchText(event).includes(needle);
  const text = normalizeText(event[field] || '');
  return text.includes(needle);
}
function automaticFolders() {
  const result = [];
  const seen = new Set();
  for (const field of ['subject', 'personnel']) {
    for (const event of allEvents) {
      const rawValue = String(event[field] || '').trim();
      // Regroupe par matière même si l'export ICS ajoute « - Semestre 1 » au nom.
      const value = field === 'subject' ? rawValue.replace(/\s*[-–—]?\s*semestre\s*\d+.*$/i, '').trim() : rawValue;
      const norm = normalizeText(value);
      if (!norm || seen.has(`${field}:${norm}`)) continue;
      seen.add(`${field}:${norm}`);
      result.push({ id: `auto:${field}:${norm}`, name: value, field, value, automatic: true, typeLabel: field === 'subject' ? 'Matière' : 'Personnel' });
    }
  }
  return result.sort((a, b) => a.typeLabel.localeCompare(b.typeLabel, 'fr') || a.name.localeCompare(b.name, 'fr'));
}
function renderFolderCard(folder, allowDelete = false) {
  const tracked = getTrackedEvents().filter(event => matchesFolder(event, folder.field, folder.value));
  const counts = getCounts(tracked);
  const presentMinutes = sumMinutes(tracked, 'present');
  const absentMinutes = sumMinutes(tracked, 'absent');
  const totalMinutes = sumMinutes(tracked);
  const card = createElement('article', 'folder-card');
  const titleRow = createElement('div', 'folder-title-row');
  titleRow.append(createElement('div', 'folder-icon', '📁'));
  const text = createElement('div');
  text.append(createElement('div', 'folder-title', folder.name));
  text.append(createElement('div', 'folder-subtitle', `${folder.typeLabel || 'Filtre personnel'} · contient « ${folder.value} »`));
  titleRow.append(text);
  if (folder.automatic) appendTag(titleRow, 'AUTO', 'tag-blue');
  card.append(titleRow);
  const stats = createElement('div', 'folder-stats');
  const presence = createElement('div', 'folder-stat');
  presence.append(createElement('strong', 'green', `${counts.present} / ${counts.total}`));
  presence.append(createElement('span', '', 'Présences / séances'));
  const absences = createElement('div', 'folder-stat');
  absences.append(createElement('strong', 'red', String(counts.absent)));
  absences.append(createElement('span', '', 'Cours manqués'));
  stats.append(presence, absences);
  card.append(stats);
  const hours = createElement('div', 'folder-hours');
  hours.append(createElement('div', '', `Heures suivies : ${formatHours(presentMinutes)} / ${formatHours(totalMinutes)}`));
  hours.append(createElement('div', '', `Heures manquées : ${formatHours(absentMinutes)}`));
  card.append(hours);
  if (allowDelete) {
    const actions = createElement('div', 'folder-actions');
    const remove = createElement('button', 'text-button', 'Supprimer le dossier');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      tracker.customFolders = tracker.customFolders.filter(item => item.id !== folder.id);
      saveTracker();
      renderFolders();
    });
    actions.append(remove);
    card.append(actions);
  }
  return card;
}
function renderFolders() {
  const automatic = automaticFolders();
  const autoContainer = $('automaticFolders');
  autoContainer.replaceChildren();
  if (!automatic.length) autoContainer.append(createElement('div', 'empty-panel', 'Les matières et personnels apparaîtront ici lorsque le calendrier aura été chargé.'));
  for (const folder of automatic) autoContainer.append(renderFolderCard(folder));

  const customContainer = $('customFolders');
  customContainer.replaceChildren();
  if (!tracker.customFolders?.length) customContainer.append(createElement('div', 'empty-panel', 'Tu n’as pas encore créé de dossier personnel.'));
  for (const folder of tracker.customFolders || []) customContainer.append(renderFolderCard({ ...folder, typeLabel: 'Filtre personnel' }, true));
}
function render() {
  renderSchedule();
  if (activeView === 'historyView') renderHistory();
  if (activeView === 'foldersView') renderFolders();
}
function switchView(viewId) {
  activeView = viewId;
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== viewId;
  for (const button of document.querySelectorAll('.tab-btn')) button.classList.toggle('active', button.dataset.view === viewId);
  if (viewId === 'historyView') renderHistory();
  if (viewId === 'foldersView') renderFolders();
}
async function loadCalendar() {
  if (!config.workerUrl) {
    notice('Ouvre les paramètres ⚙ et ajoute l’adresse de ton Worker Cloudflare.');
    $('syncStatus').textContent = 'Connexion non configurée';
    return;
  }
  $('refreshBtn').disabled = true;
  $('refreshBtn').textContent = 'Chargement…';
  try {
    const url = config.workerUrl.replace(/\/$/, '') + '/calendar';
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Le serveur répond ${response.status}`);
    const data = await response.json();
    if (!data.ics) throw new Error('Aucun calendrier reçu. Vérifie le secret ICS_URL dans Cloudflare.');
    const parsedEvents = parseIcs(data.ics);
    mergeArchive(parsedEvents);
    processPastDays();
    render();
    const updated = data.updatedAt ? new Date(data.updatedAt) : null;
    $('syncStatus').textContent = updated
      ? `Synchronisé le ${updated.toLocaleDateString('fr-FR')} à ${updated.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
      : 'Calendrier chargé';
    const excludedCount = (String(data.ics).match(/MAN\s*SVTC\s*[AB]/gi) || []).length;
    notice(`${parsedEvents.length} séance(s) récupérée(s). Les groupes MAN SVTC A et B sont masqués.${excludedCount ? ` ${excludedCount} mention(s) SVTC A/B détectée(s).` : ''}`);
  } catch (error) {
    notice(`Impossible de charger le calendrier : ${error.message}`, true);
    $('syncStatus').textContent = 'Erreur de synchronisation';
    console.error(error);
  } finally {
    $('refreshBtn').disabled = false;
    $('refreshBtn').textContent = '↻ Actualiser';
  }
}
async function refreshNow() { await loadCalendar(); }
function openFolderDialog() {
  $('folderForm').reset();
  $('folderDialog').showModal();
}

// Navigation et contrôles
$('prevWeek').addEventListener('click', () => { weekOffset--; renderSchedule(); });
$('nextWeek').addEventListener('click', () => { weekOffset++; renderSchedule(); });
$('todayBtn').addEventListener('click', () => { weekOffset = 0; renderSchedule(); });
$('refreshBtn').addEventListener('click', refreshNow);
$('settingsBtn').addEventListener('click', () => {
  $('workerUrl').value = config.workerUrl || '';
  $('settingsDialog').showModal();
});
$('cancelSettings').addEventListener('click', () => $('settingsDialog').close());
$('settingsForm').addEventListener('submit', event => {
  event.preventDefault();
  config = { ...config, workerUrl: $('workerUrl').value.trim().replace(/\/$/, '') };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  $('settingsDialog').close();
  loadCalendar();
});
document.querySelectorAll('.tab-btn').forEach(button => button.addEventListener('click', () => switchView(button.dataset.view)));
$('historyFilter').addEventListener('change', renderHistory);
$('createFolderBtn').addEventListener('click', openFolderDialog);
$('closeFolderDialog').addEventListener('click', () => $('folderDialog').close());
$('cancelFolder').addEventListener('click', () => $('folderDialog').close());
$('folderForm').addEventListener('submit', event => {
  event.preventDefault();
  const name = $('folderName').value.trim();
  const field = $('folderField').value;
  const value = $('folderValue').value.trim();
  if (!name || !value) return;
  tracker.customFolders ||= [];
  tracker.customFolders.push({
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name, field, value, automatic: false, typeLabel: 'Filtre personnel'
  });
  saveTracker();
  $('folderDialog').close();
  renderFolders();
});

// Traite les journées passées à l'ouverture et au retour au premier plan.
let lastObservedDate = isoToday();
function handleAppWake() {
  processPastDays();
  const nowDate = isoToday();
  if (nowDate !== lastObservedDate) {
    lastObservedDate = nowDate;
    editingDay = null;
    attendanceDraft = {};
    render();
  } else if (activeView === 'historyView') {
    renderHistory();
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) handleAppWake(); });
window.addEventListener('focus', handleAppWake);
window.addEventListener('load', () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Service worker non enregistré', error));
});

// Restaure les séances déjà récupérées pour que l'emploi du temps et l'historique restent lisibles hors ligne.
allEvents = Object.values(tracker.archivedEvents || {})
  .map(event => ({ ...event, start: new Date(event.startISO), end: event.endISO ? new Date(event.endISO) : null }))
  .filter(event => event.start instanceof Date && !Number.isNaN(event.start.getTime()))
  .sort((a, b) => a.start - b.start);
processPastDays();
render();
loadCalendar();
// Si l'application reste ouverte à minuit, le passage au jour suivant est détecté.
// Si le navigateur est suspendu ou fermé, le rattrapage se fait à sa prochaine ouverture/activation.
window.setInterval(handleAppWake, 30 * 1000);
