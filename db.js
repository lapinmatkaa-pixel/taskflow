/* TaskFlow data layer — localStorage CRUD, JSON backup and .ics export. No dependencies. */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'taskflow.db.v1';
  const VERSION = '1.0.0';
  const RECURRENCES = ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
  const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
  const THEMES = ['dark', 'light'];
  const SORT_OPTIONS = ['date', 'alpha'];
  const WEEK_STARTS = ['mon', 'sun'];
  const TIME_FORMATS = ['24h', '12h'];
  const LANGUAGES = ['tr', 'fi', 'en', 'de', 'es', 'fr', 'ru', 'ar'];
  const LIST_COLORS = ['#7c6cf6', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6', '#a855f7'];

  const BUILTIN_LISTS = [
    { id: 'personal', name: 'Kişisel', nameKey: 'list.personal', color: '#7c6cf6' },
    { id: 'work', name: 'İş', nameKey: 'list.work', color: '#3b82f6' },
    { id: 'shopping', name: 'Alışveriş', nameKey: 'list.shopping', color: '#22c55e' },
    { id: 'wishlist', name: 'İstek Listesi', nameKey: 'list.wishlist', color: '#ec4899' }
  ];
  const BUILTIN_BY_ID = {};
  BUILTIN_LISTS.forEach(function (item) { BUILTIN_BY_ID[item.id] = item; });

  const DEFAULT_SETTINGS = {
    theme: 'dark',
    lang: 'tr',
    sortBy: 'date',
    startList: 'personal',
    weekStart: 'mon',
    timeFormat: '24h',
    dailySummaryTime: '09:00',
    notifySound: true,
    notifyVibrate: true,
    notifySpeak: false
  };

  function createDefaultLists() {
    return BUILTIN_LISTS.map(function (item) {
      return {
        id: item.id,
        name: item.name,
        nameKey: item.nameKey,
        color: item.color,
        isDefault: true,
        createdAt: nowIso()
      };
    });
  }

  function createDefaultData() {
    return {
      version: 1,
      lists: createDefaultLists(),
      tasks: [],
      settings: Object.assign({}, DEFAULT_SETTINGS)
    };
  }

  let storageAvailable = true;
  let state = loadState();

  /* ---------- Small helpers ---------- */

  function nowIso() {
    return new Date().toISOString();
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function dbError(code, message) {
    const error = new Error(message || code);
    error.code = code;
    return error;
  }

  function uid(prefix) {
    const p = prefix || 'id';
    try {
      if (global.crypto && typeof global.crypto.randomUUID === 'function') {
        return p + '_' + global.crypto.randomUUID();
      }
    } catch (err) { /* fall through */ }
    return p + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  function cleanId(value, prefix) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 80) return null;
    if (!/^[A-Za-z0-9_.:-]+$/.test(trimmed)) return null;
    return trimmed;
  }

  function isValidDateStr(value) {
    if (typeof value !== 'string') return false;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const date = new Date(0);
    date.setHours(0, 0, 0, 0);
    date.setFullYear(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  }

  function normTime(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) return null;
    return String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
  }

  function safeIso(value, fallback) {
    if (typeof value === 'string') {
      const time = Date.parse(value);
      if (!Number.isNaN(time)) return new Date(time).toISOString();
    }
    return fallback;
  }

  function cleanColor(value, fallback) {
    if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value.toLowerCase();
    return fallback;
  }

  function foldName(value) {
    const text = String(value || '').trim();
    try { return text.toLocaleLowerCase('tr'); } catch (err) { return text.toLowerCase(); }
  }

  /* ---------- Normalisation ---------- */

  function normalizeSubtasks(rawList) {
    if (!Array.isArray(rawList)) return [];
    const seen = {};
    const result = [];
    rawList.slice(0, 100).forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      const text = String(raw.text === undefined || raw.text === null ? '' : raw.text).trim().slice(0, 200);
      if (!text) return;
      let id = cleanId(raw.id, 'sub');
      if (!id || seen[id]) id = uid('sub');
      seen[id] = true;
      result.push({ id: id, text: text, done: Boolean(raw.done) });
    });
    return result;
  }

  function normalizeList(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    let id = cleanId(raw.id, 'list');
    const builtin = id ? BUILTIN_BY_ID[id] : null;
    if (!id) {
      if (builtin) id = builtin.id;
      else id = uid('list');
    }
    const name = String(raw.name === undefined || raw.name === null ? '' : raw.name).trim().slice(0, 60);
    if (!builtin && !name) return null;

    let nameKey = null;
    if (builtin) {
      if (Object.prototype.hasOwnProperty.call(raw, 'nameKey')) {
        nameKey = raw.nameKey === builtin.nameKey ? builtin.nameKey : null;
      } else {
        nameKey = name === builtin.name ? builtin.nameKey : null;
      }
    }

    return {
      id: id,
      name: name || builtin.name,
      nameKey: nameKey,
      color: cleanColor(raw.color, builtin ? builtin.color : LIST_COLORS[index % LIST_COLORS.length]),
      isDefault: Boolean(builtin),
      createdAt: safeIso(raw.createdAt, nowIso())
    };
  }

  function normalizeTask(raw, listIds, fallbackListId) {
    if (!raw || typeof raw !== 'object') return null;
    const title = String(raw.title === undefined || raw.title === null ? '' : raw.title).trim().slice(0, 300);
    if (!title) return null;

    const dueDate = isValidDateStr(raw.dueDate) ? raw.dueDate : null;
    const dueTime = dueDate ? normTime(raw.dueTime) : null;
    const recurrence = RECURRENCES.indexOf(raw.recurrence) !== -1 ? raw.recurrence : 'none';
    const priority = PRIORITIES.indexOf(raw.priority) !== -1 ? raw.priority : 'normal';
    const listId = listIds[raw.listId] ? raw.listId : fallbackListId;
    const completed = Boolean(raw.completed);
    const createdAt = safeIso(raw.createdAt, nowIso());
    const completedAt = completed ? safeIso(raw.completedAt, nowIso()) : null;
    let recurrenceAnchor = null;
    if (recurrence !== 'none' && dueDate) {
      recurrenceAnchor = isValidDateStr(raw.recurrenceAnchor) ? raw.recurrenceAnchor : dueDate;
    }

    return {
      id: cleanId(raw.id, 'task') || uid('task'),
      title: title,
      notes: String(raw.notes === undefined || raw.notes === null ? '' : raw.notes).slice(0, 4000).trim(),
      listId: listId,
      dueDate: dueDate,
      dueTime: dueTime,
      recurrence: recurrence,
      priority: priority,
      subtasks: normalizeSubtasks(raw.subtasks),
      completed: completed,
      createdAt: createdAt,
      completedAt: completedAt,
      updatedAt: safeIso(raw.updatedAt, createdAt),
      recurrenceAnchor: recurrenceAnchor
    };
  }

  function sanitizeSettings(input, base, lists) {
    const source = input && typeof input === 'object' ? input : {};
    const out = Object.assign({}, base);
    if (THEMES.indexOf(source.theme) !== -1) out.theme = source.theme;
    if (LANGUAGES.indexOf(source.lang) !== -1) out.lang = source.lang;
    if (SORT_OPTIONS.indexOf(source.sortBy) !== -1) out.sortBy = source.sortBy;
    if (WEEK_STARTS.indexOf(source.weekStart) !== -1) out.weekStart = source.weekStart;
    if (TIME_FORMATS.indexOf(source.timeFormat) !== -1) out.timeFormat = source.timeFormat;
    const summaryTime = normTime(source.dailySummaryTime);
    if (summaryTime) out.dailySummaryTime = summaryTime;
    if (typeof source.notifySound === 'boolean') out.notifySound = source.notifySound;
    if (typeof source.notifyVibrate === 'boolean') out.notifyVibrate = source.notifyVibrate;
    if (typeof source.notifySpeak === 'boolean') out.notifySpeak = source.notifySpeak;

    const ids = {};
    lists.forEach(function (list) { ids[list.id] = true; });
    if (ids[source.startList]) out.startList = source.startList;
    if (!ids[out.startList]) out.startList = ids.personal ? 'personal' : (lists[0] ? lists[0].id : 'personal');
    return out;
  }

  function buildFromBackup(data) {
    const rawLists = Array.isArray(data.lists) ? data.lists : [];
    const lists = [];
    const usedListIds = {};

    rawLists.slice(0, 200).forEach(function (raw, index) {
      const list = normalizeList(raw, index);
      if (!list) return;
      if (usedListIds[list.id]) {
        if (list.isDefault) return;
        list.id = uid('list');
      }
      usedListIds[list.id] = true;
      lists.push(list);
    });

    /* Default lists always exist so the app never loses its basic structure. */
    BUILTIN_LISTS.forEach(function (builtin) {
      if (!usedListIds[builtin.id]) {
        const list = normalizeList(builtin, lists.length);
        usedListIds[builtin.id] = true;
        lists.push(list);
      }
    });

    const settings = sanitizeSettings(data.settings, DEFAULT_SETTINGS, lists);
    const fallbackListId = usedListIds[settings.startList] ? settings.startList : (usedListIds.personal ? 'personal' : lists[0].id);
    const tasks = [];
    const usedTaskIds = {};

    (Array.isArray(data.tasks) ? data.tasks : []).slice(0, 50000).forEach(function (raw) {
      const task = normalizeTask(raw, usedListIds, fallbackListId);
      if (!task) return;
      if (usedTaskIds[task.id]) task.id = uid('task');
      usedTaskIds[task.id] = true;
      tasks.push(task);
    });

    return { version: 1, lists: lists, tasks: tasks, settings: settings };
  }

  function createDefaultDataFromState() {
    return createDefaultData();
  }

  /* ---------- Persistence ---------- */

  function getStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (err) { /* storage blocked */ }
    return null;
  }

  function loadState() {
    const storage = getStorage();
    if (!storage) {
      storageAvailable = false;
      return createDefaultDataFromState();
    }
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) {
        storageAvailable = true;
        return createDefaultDataFromState();
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.lists) || !Array.isArray(parsed.tasks)) {
        return createDefaultDataFromState();
      }
      storageAvailable = true;
      return buildFromBackup(parsed);
    } catch (err) {
      storageAvailable = true;
      return createDefaultDataFromState();
    }
  }

  function save() {
    const storage = getStorage();
    if (!storage) {
      storageAvailable = false;
      return false;
    }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageAvailable = true;
      return true;
    } catch (err) {
      storageAvailable = false;
      return false;
    }
  }

  function reload() {
    state = loadState();
    return state;
  }

  /* ---------- Lists ---------- */

  function getLists() {
    return clone(state.lists);
  }

  function getList(id) {
    const found = state.lists.find(function (list) { return list.id === id; });
    return found ? clone(found) : null;
  }

  function addList(input) {
    const data = input && typeof input === 'object' ? input : {};
    const name = String(data.name === undefined || data.name === null ? '' : data.name).trim().slice(0, 60);
    if (!name) throw dbError('LIST_NAME_REQUIRED');
    const folded = foldName(name);
    if (state.lists.some(function (list) { return foldName(list.name) === folded; })) {
      throw dbError('LIST_NAME_EXISTS');
    }
    const list = {
      id: uid('list'),
      name: name,
      nameKey: null,
      color: cleanColor(data.color, LIST_COLORS[state.lists.length % LIST_COLORS.length]),
      isDefault: false,
      createdAt: nowIso()
    };
    state.lists.push(list);
    save();
    return clone(list);
  }

  function updateList(id, patch) {
    const list = state.lists.find(function (item) { return item.id === id; });
    if (!list) throw dbError('LIST_NOT_FOUND');
    const changes = patch && typeof patch === 'object' ? patch : {};

    if (Object.prototype.hasOwnProperty.call(changes, 'name')) {
      const name = String(changes.name === undefined || changes.name === null ? '' : changes.name).trim().slice(0, 60);
      if (!name) throw dbError('LIST_NAME_REQUIRED');
      const folded = foldName(name);
      const duplicate = state.lists.some(function (item) {
        return item.id !== id && foldName(item.name) === folded;
      });
      if (duplicate) throw dbError('LIST_NAME_EXISTS');
      list.name = name;
      if (list.isDefault) {
        if (Object.prototype.hasOwnProperty.call(changes, 'nameKey')) {
          const builtin = BUILTIN_BY_ID[list.id];
          list.nameKey = builtin && changes.nameKey === builtin.nameKey ? builtin.nameKey : null;
        } else {
          list.nameKey = null;
        }
      }
    } else if (Object.prototype.hasOwnProperty.call(changes, 'nameKey') && list.isDefault) {
      const builtin = BUILTIN_BY_ID[list.id];
      list.nameKey = builtin && changes.nameKey === builtin.nameKey ? builtin.nameKey : null;
    }

    if (Object.prototype.hasOwnProperty.call(changes, 'color')) {
      const color = cleanColor(changes.color, null);
      if (color) list.color = color;
    }

    save();
    return clone(list);
  }

  function deleteList(id) {
    const index = state.lists.findIndex(function (item) { return item.id === id; });
    if (index === -1) throw dbError('LIST_NOT_FOUND');
    if (state.lists[index].isDefault) throw dbError('LIST_DEFAULT_PROTECTED');

    const fallback = state.lists.some(function (item) { return item.id === 'personal'; })
      ? 'personal'
      : state.lists.find(function (item) { return item.id !== id; }).id;
    let moved = 0;
    state.tasks.forEach(function (task) {
      if (task.listId === id) {
        task.listId = fallback;
        task.updatedAt = nowIso();
        moved += 1;
      }
    });
    state.lists.splice(index, 1);
    if (state.settings.startList === id) state.settings.startList = fallback;
    save();
    return { moved: moved, fallback: fallback };
  }

  /* ---------- Tasks ---------- */

  function getTasks() {
    return clone(state.tasks);
  }

  function getTask(id) {
    const found = state.tasks.find(function (task) { return task.id === id; });
    return found ? clone(found) : null;
  }

  function resolveListId(candidate, current) {
    if (typeof candidate === 'string' && state.lists.some(function (list) { return list.id === candidate; })) return candidate;
    if (current) return current;
    if (state.lists.some(function (list) { return list.id === state.settings.startList; })) return state.settings.startList;
    return state.lists[0] ? state.lists[0].id : 'personal';
  }

  function addTask(input) {
    const data = input && typeof input === 'object' ? input : {};
    const title = String(data.title === undefined || data.title === null ? '' : data.title).trim().slice(0, 300);
    if (!title) throw dbError('TASK_TITLE_REQUIRED');

    const createdAt = nowIso();
    const task = normalizeTask({
      id: uid('task'),
      title: title,
      notes: data.notes,
      listId: data.listId,
      dueDate: data.dueDate,
      dueTime: data.dueTime,
      recurrence: data.recurrence,
      priority: data.priority,
      subtasks: data.subtasks,
      completed: Boolean(data.completed),
      createdAt: createdAt,
      completedAt: data.completed ? createdAt : null,
      updatedAt: createdAt,
      recurrenceAnchor: data.recurrenceAnchor
    }, listIdMap(), resolveListId(data.listId, null));

    state.tasks.push(task);
    save();
    return clone(task);
  }

  function updateTask(id, patch) {
    const index = state.tasks.findIndex(function (task) { return task.id === id; });
    if (index === -1) throw dbError('TASK_NOT_FOUND');
    const previous = state.tasks[index];
    const changes = patch && typeof patch === 'object' ? patch : {};
    const next = Object.assign({}, previous);
    next.subtasks = previous.subtasks.map(function (item) { return Object.assign({}, item); });

    if (Object.prototype.hasOwnProperty.call(changes, 'title')) {
      const title = String(changes.title === undefined || changes.title === null ? '' : changes.title).trim().slice(0, 300);
      if (!title) throw dbError('TASK_TITLE_REQUIRED');
      next.title = title;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'notes')) {
      next.notes = String(changes.notes === undefined || changes.notes === null ? '' : changes.notes).slice(0, 4000).trim();
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'listId')) {
      next.listId = resolveListId(changes.listId, previous.listId);
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'dueDate')) {
      next.dueDate = isValidDateStr(changes.dueDate) ? changes.dueDate : null;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'dueTime')) {
      next.dueTime = normTime(changes.dueTime);
    }
    if (!next.dueDate) next.dueTime = null;
    if (Object.prototype.hasOwnProperty.call(changes, 'recurrence')) {
      next.recurrence = RECURRENCES.indexOf(changes.recurrence) !== -1 ? changes.recurrence : previous.recurrence;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'priority')) {
      next.priority = PRIORITIES.indexOf(changes.priority) !== -1 ? changes.priority : previous.priority;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'subtasks')) {
      next.subtasks = normalizeSubtasks(changes.subtasks);
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'completed')) {
      next.completed = Boolean(changes.completed);
      next.completedAt = next.completed ? (previous.completed ? previous.completedAt : nowIso()) : null;
    }

    const recurrenceChanged = Object.prototype.hasOwnProperty.call(changes, 'recurrence') ||
      Object.prototype.hasOwnProperty.call(changes, 'dueDate');
    if (next.recurrence !== 'none' && next.dueDate) {
      if (Object.prototype.hasOwnProperty.call(changes, 'recurrenceAnchor')) {
        next.recurrenceAnchor = isValidDateStr(changes.recurrenceAnchor) ? changes.recurrenceAnchor : next.dueDate;
      } else if (recurrenceChanged || !previous.recurrenceAnchor) {
        next.recurrenceAnchor = next.dueDate;
      }
    } else {
      next.recurrenceAnchor = null;
    }

    next.updatedAt = nowIso();
    state.tasks[index] = next;
    save();
    return clone(next);
  }

  function deleteTask(id) {
    const index = state.tasks.findIndex(function (task) { return task.id === id; });
    if (index === -1) throw dbError('TASK_NOT_FOUND');
    const removed = state.tasks.splice(index, 1)[0];
    save();
    return clone(removed);
  }

  function restoreTask(input, index) {
    const data = input && typeof input === 'object' ? input : {};
    const task = normalizeTask(data, listIdMap(), resolveListId(data.listId, null));
    if (!task) throw dbError('TASK_TITLE_REQUIRED');
    if (state.tasks.some(function (item) { return item.id === task.id; })) task.id = uid('task');
    let position = state.tasks.length;
    if (Number.isInteger(index)) position = Math.max(0, Math.min(index, state.tasks.length));
    state.tasks.splice(position, 0, task);
    save();
    return clone(task);
  }

  function listIdMap() {
    const map = {};
    state.lists.forEach(function (list) { map[list.id] = true; });
    return map;
  }

  /* ---------- Settings & reset ---------- */

  function getSettings() {
    return clone(state.settings);
  }

  function updateSettings(patch) {
    const changes = patch && typeof patch === 'object' ? patch : {};
    const merged = Object.assign({}, state.settings, changes);
    state.settings = sanitizeSettings(merged, state.settings, state.lists);
    save();
    return clone(state.settings);
  }

  function resetAll() {
    state = createDefaultData();
    save();
    return clone(state);
  }

  /* ---------- Backup: JSON ---------- */

  function exportJSON(pretty) {
    const payload = {
      app: 'TaskFlow',
      version: 1,
      exportedAt: nowIso(),
      lists: state.lists,
      tasks: state.tasks,
      settings: state.settings
    };
    return JSON.stringify(payload, null, pretty === false ? 0 : 2);
  }

  function parseBackup(raw) {
    let parsed;
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw); } catch (err) { throw dbError('INVALID_BACKUP'); }
    } else {
      parsed = raw;
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tasks) || !Array.isArray(parsed.lists)) {
      throw dbError('INVALID_BACKUP');
    }
    if (parsed.app !== undefined && parsed.app !== 'TaskFlow') throw dbError('INVALID_BACKUP');
    return buildFromBackup(parsed);
  }

  function importJSON(raw) {
    const built = parseBackup(raw);
    state = built;
    save();
    return { tasks: state.tasks.length, lists: state.lists.length, settings: clone(state.settings) };
  }

  /* ---------- Backup: iCalendar (.ics) ---------- */

  function icsEscape(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/\\/g, '\\\\')
      .replace(/\r\n|\r|\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function icsToken(value) {
    return String(value === undefined || value === null ? '' : value).replace(/[\r\n]/g, '').trim();
  }

  function pad2(number) {
    return String(number).padStart(2, '0');
  }

  function compactDate(date) {
    return String(date.getFullYear()) + pad2(date.getMonth() + 1) + pad2(date.getDate());
  }

  function utcStamp(date) {
    return compactDate(date) + 'T' + pad2(date.getHours()) + pad2(date.getMinutes()) + pad2(date.getSeconds()) + 'Z';
  }

  function foldIcsLine(line) {
    const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
    function byteLength(char) {
      if (encoder) return encoder.encode(char).length;
      return unescape(encodeURIComponent(char)).length;
    }
    const parts = [];
    let current = '';
    let bytes = 0;
    for (const char of String(line)) {
      const size = byteLength(char);
      if (bytes + size > 75) {
        parts.push(current);
        current = ' ' + char;
        bytes = 1 + size;
      } else {
        current += char;
        bytes += size;
      }
    }
    parts.push(current);
    return parts.join('\r\n');
  }

  function exportICS(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const resolveListName = typeof opts.listName === 'function'
      ? opts.listName
      : function (list) { return list ? list.name : ''; };

    const listsById = {};
    state.lists.forEach(function (list) { listsById[list.id] = list; });

    const events = state.tasks.filter(function (task) {
      return !task.completed && task.dueDate;
    }).slice().sort(function (a, b) {
      if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
      const at = a.dueTime || '99:99';
      const bt = b.dueTime || '99:99';
      if (at !== bt) return at < bt ? -1 : 1;
      return a.createdAt < b.createdAt ? -1 : (a.createdAt > b.createdAt ? 1 : 0);
    });

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//TaskFlow//Daily Planner//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:TaskFlow'
    ];

    events.forEach(function (task) {
      const dateParts = task.dueDate.split('-').map(Number);
      const year = dateParts[0];
      const month = dateParts[1];
      const day = dateParts[2];
      const stamp = utcStamp(new Date());

      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + icsToken(task.id) + '@taskflow.local');
      lines.push('DTSTAMP:' + stamp);
      if (task.dueTime) {
        const timeParts = task.dueTime.split(':').map(Number);
        const start = new Date(year, month - 1, day, timeParts[0], timeParts[1], 0, 0);
        const end = new Date(start.getTime() + 30 * 60 * 1000);
        lines.push('DTSTART:' + utcStamp(start));
        lines.push('DTEND:' + utcStamp(end));
      } else {
        const nextDay = new Date(year, month - 1, day);
        nextDay.setDate(nextDay.getDate() + 1);
        lines.push('DTSTART;VALUE=DATE:' + compactDate(new Date(year, month - 1, day)));
        lines.push('DTEND;VALUE=DATE:' + compactDate(nextDay));
      }
      lines.push('SUMMARY:' + icsEscape(task.title));
      if (task.notes) lines.push('DESCRIPTION:' + icsEscape(task.notes));

      const list = listsById[task.listId];
      if (list) {
        const listName = resolveListName(list);
        if (listName) lines.push('CATEGORIES:' + icsEscape(listName));
      }

      const priorityMap = { low: 9, normal: 5, high: 3, urgent: 1 };
      lines.push('PRIORITY:' + priorityMap[task.priority]);
      lines.push('STATUS:CONFIRMED');
      lines.push('TRANSP:OPAQUE');

      const rruleMap = {
        daily: 'FREQ=DAILY',
        weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
        weekly: 'FREQ=WEEKLY',
        monthly: 'FREQ=MONTHLY',
        yearly: 'FREQ=YEARLY'
      };
      if (rruleMap[task.recurrence]) lines.push('RRULE:' + rruleMap[task.recurrence]);
      lines.push('END:VEVENT');
    });

    lines.push('END:VCALENDAR');
    return lines.map(foldIcsLine).join('\r\n') + '\r\n';
  }

  /* ---------- Public API ---------- */

  global.TaskFlowDB = {
    STORAGE_KEY: STORAGE_KEY,
    VERSION: VERSION,
    RECURRENCES: RECURRENCES,
    PRIORITIES: PRIORITIES,
    LIST_COLORS: LIST_COLORS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    uid: uid,
    init: function () { return reload(); },
    reload: reload,
    isStorageAvailable: function () { return storageAvailable; },
    getLists: getLists,
    getList: getList,
    addList: addList,
    updateList: updateList,
    deleteList: deleteList,
    getTasks: getTasks,
    getTask: getTask,
    addTask: addTask,
    updateTask: updateTask,
    deleteTask: deleteTask,
    restoreTask: restoreTask,
    getSettings: getSettings,
    updateSettings: updateSettings,
    resetAll: resetAll,
    exportJSON: exportJSON,
    importJSON: importJSON,
    exportICS: exportICS
  };
})(typeof window !== 'undefined' ? window : globalThis);
