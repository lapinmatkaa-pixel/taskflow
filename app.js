/* TaskFlow UI layer: views, grouping, recurrence, reminders, voice and PWA wiring. */
(function () {
  'use strict';

  const DB = window.TaskFlowDB;
  const I18N = window.TaskFlowI18n;
  const t = I18N.t;
  const REMINDER_KEY = 'taskflow.reminders.v1';
  const SIDEBAR_KEY = 'taskflow.sidebar.collapsed';
  const VIEW_TYPES = ['all', 'today', 'upcoming', 'completed', 'list'];
  const GROUP_ORDER = ['overdue', 'today', 'tomorrow', 'thisWeek', 'nextWeek', 'thisMonth', 'later', 'noDate'];
  const PRIORITY_WEIGHT = { low: 1, normal: 2, high: 3, urgent: 4 };
  const COLOR_KEYS = {
    '#7c6cf6': 'color.violet',
    '#3b82f6': 'color.blue',
    '#22c55e': 'color.green',
    '#f59e0b': 'color.amber',
    '#ef4444': 'color.red',
    '#ec4899': 'color.pink',
    '#14b8a6': 'color.teal',
    '#a855f7': 'color.purple'
  };
  const TOAST_ICONS = { success: 'check-circle', error: 'alert', info: 'info', reminder: 'bell' };

  const desktopMq = window.matchMedia('(min-width: 960px)');
  const reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');

  const el = {};
  const state = {
    view: { type: 'all' },
    search: '',
    filter: 'all',
    quickListId: null,
    quickDueKey: null,
    selectMode: false,
    selectedIds: {},
    editingTaskId: null,
    editingListId: null,
    subtasksDraft: [],
    listColor: DB.LIST_COLORS[0],
    confirmResolver: null,
    deferredPrompt: null,
    recognition: null,
    listening: false,
    voiceSubmitOnEnd: false,
    voiceHadError: false,
    voiceGotResult: false,
    speaking: false,
    speakSession: 0,
    audioCtx: null,
    swRegistration: null,
    reminderTimer: null,
    reminders: { fired: {}, summaryDate: null },
    storageWarned: false,
    lastRenderedDay: null
  };

  /* ---------- Small helpers ---------- */

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function $$(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  function icon(name) {
    return '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function pad2(number) {
    return String(number).padStart(2, '0');
  }

  function toDateStr(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function todayStr() {
    return toDateStr(new Date());
  }

  function parseDateStr(value) {
    const parts = value.split('-').map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function makeDate(year, monthIndex, day) {
    const date = new Date(0);
    date.setHours(0, 0, 0, 0);
    date.setFullYear(year, monthIndex, day);
    return date;
  }

  function addDaysStr(value, days) {
    const date = parseDateStr(value);
    date.setDate(date.getDate() + days);
    return toDateStr(date);
  }

  function startOfWeekStr(value, weekStart) {
    const date = parseDateStr(value);
    const day = date.getDay();
    const diff = weekStart === 'sun' ? day : (day + 6) % 7;
    date.setDate(date.getDate() - diff);
    return toDateStr(date);
  }

  function endOfMonthStr(value) {
    const date = parseDateStr(value);
    return toDateStr(makeDate(date.getFullYear(), date.getMonth() + 1, 0));
  }

  function daysInMonth(year, monthIndex) {
    return makeDate(year, monthIndex + 1, 0).getDate();
  }

  function dateTimeFrom(dateStr, timeStr) {
    const d = dateStr.split('-').map(Number);
    const tm = timeStr.split(':').map(Number);
    return new Date(d[0], d[1] - 1, d[2], tm[0], tm[1], 0, 0);
  }

  function getDateGroup(task, today, weekStart) {
    if (!task.dueDate) return 'noDate';
    if (task.dueDate < today) return 'overdue';
    if (task.dueDate === today) return 'today';
    const tomorrow = addDaysStr(today, 1);
    if (task.dueDate === tomorrow) return 'tomorrow';
    const weekStartDate = startOfWeekStr(today, weekStart);
    const weekEnd = addDaysStr(weekStartDate, 6);
    const nextWeekEnd = addDaysStr(weekStartDate, 13);
    const monthEnd = endOfMonthStr(today);
    if (task.dueDate <= weekEnd) return 'thisWeek';
    if (task.dueDate <= nextWeekEnd) return 'nextWeek';
    if (task.dueDate <= monthEnd) return 'thisMonth';
    return 'later';
  }

  /* Returns the next due date (YYYY-MM-DD) for a recurring task, or null. */
  function nextOccurrence(task, today) {
    if (!task || !task.recurrence || task.recurrence === 'none') return null;
    const anchor = task.dueDate || today;
    const anchorDay = task.recurrenceAnchor ? parseDateStr(task.recurrenceAnchor).getDate() : parseDateStr(anchor).getDate();
    const date = parseDateStr(anchor);

    if (task.recurrence === 'daily') return addDaysStr(anchor, 1);
    if (task.recurrence === 'weekdays') {
      let next = addDaysStr(anchor, 1);
      while (parseDateStr(next).getDay() === 0 || parseDateStr(next).getDay() === 6) next = addDaysStr(next, 1);
      return next;
    }
    if (task.recurrence === 'weekly') return addDaysStr(anchor, 7);
    if (task.recurrence === 'monthly') {
      const year = date.getFullYear();
      const month = date.getMonth() + 1;
      const day = Math.min(anchorDay, daysInMonth(year, month));
      return toDateStr(makeDate(year, month, day));
    }
    if (task.recurrence === 'yearly') {
      const year = date.getFullYear() + 1;
      const month = date.getMonth();
      const day = Math.min(anchorDay, daysInMonth(year, month));
      return toDateStr(makeDate(year, month, day));
    }
    return null;
  }

  function nextRecurringInput(task, nextDate) {
    return {
      title: task.title,
      notes: task.notes,
      listId: task.listId,
      dueDate: nextDate,
      dueTime: task.dueTime,
      recurrence: task.recurrence,
      priority: task.priority,
      subtasks: task.subtasks.map(function (item) {
        return { id: DB.uid('sub'), text: item.text, done: false };
      }),
      recurrenceAnchor: task.recurrenceAnchor || task.dueDate || nextDate
    };
  }

  /* ---------- Formatting & list helpers ---------- */

  function currentLocale() {
    return I18N.getLocale(DB.getSettings().lang);
  }

  function foldName(value) {
    const text = String(value === undefined || value === null ? '' : value).trim();
    try { return text.toLocaleLowerCase(currentLocale()); } catch (err) { return text.toLowerCase(); }
  }

  function listDisplayName(list) {
    if (!list) return '';
    if (list.nameKey) {
      const translated = t(list.nameKey);
      if (translated !== list.nameKey) return translated;
    }
    return list.name || '';
  }

  function listMapOf(lists) {
    const map = {};
    lists.forEach(function (list) { map[list.id] = list; });
    return map;
  }

  function formatHeroDate() {
    const locale = currentLocale();
    try {
      return new Intl.DateTimeFormat(locale, {
        calendar: 'gregory', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
      }).format(new Date()).toLocaleUpperCase(locale);
    } catch (err) {
      return todayStr();
    }
  }

  function formatShortDate(dateStr) {
    if (!dateStr) return '';
    const locale = currentLocale();
    const date = parseDateStr(dateStr);
    const options = { calendar: 'gregory', day: 'numeric', month: 'short' };
    if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
    try { return new Intl.DateTimeFormat(locale, options).format(date); } catch (err) { return dateStr; }
  }

  function formatLongDate(dateStr) {
    if (!dateStr) return '';
    const locale = currentLocale();
    const date = parseDateStr(dateStr);
    const options = { calendar: 'gregory', weekday: 'short', day: 'numeric', month: 'long' };
    if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
    try { return new Intl.DateTimeFormat(locale, options).format(date); } catch (err) { return dateStr; }
  }

  function formatTime(timeStr, settings) {
    if (!timeStr) return '';
    const cfg = settings || DB.getSettings();
    const parts = timeStr.split(':').map(Number);
    if (cfg.timeFormat !== '12h') return pad2(parts[0]) + ':' + pad2(parts[1]);
    try {
      return new Intl.DateTimeFormat(I18N.getLocale(cfg.lang), {
        hour: 'numeric', minute: '2-digit', hour12: true
      }).format(new Date(2000, 0, 1, parts[0], parts[1]));
    } catch (err) {
      return pad2(parts[0]) + ':' + pad2(parts[1]);
    }
  }

  function priorityLabel(priority) { return t('priority.' + priority); }
  function recurrenceLabel(recurrence) { return t('recurrence.' + recurrence); }

  function getQuickTargetId(lists, settings) {
    const options = lists || DB.getLists();
    const cfg = settings || DB.getSettings();
    const exists = function (id) { return options.some(function (list) { return list.id === id; }); };
    if (state.quickListId && exists(state.quickListId)) return state.quickListId;
    if (state.view.type === 'list' && exists(state.view.listId)) return state.view.listId;
    if (exists(cfg.startList)) return cfg.startList;
    return options.some(function (list) { return list.id === 'personal'; }) ? 'personal' : (options[0] ? options[0].id : 'personal');
  }

  function setSelectOptions(select, options, value) {
    const signature = options.map(function (item) { return item.value + '\u0001' + item.label; }).join('\u0002');
    if (select.dataset.optionsSignature !== signature) {
      select.innerHTML = options.map(function (item) {
        return '<option value="' + escapeHtml(item.value) + '">' + escapeHtml(item.label) + '</option>';
      }).join('');
      select.dataset.optionsSignature = signature;
    }
    if (value !== undefined && value !== null) select.value = value;
  }

  /* ---------- Grouping & filtering ---------- */

  function matchesQuery(task, needle, locale, listMap) {
    const list = listMap[task.listId];
    const haystack = [task.title, task.notes, list ? listDisplayName(list) : '']
      .concat(task.subtasks.map(function (item) { return item.text; }))
      .join('\n')
      .toLocaleLowerCase(locale);
    return haystack.indexOf(needle) !== -1;
  }

  function matchesFilter(task) {
    if (state.filter === 'important') return task.priority === 'high' || task.priority === 'urgent';
    if (state.filter === 'recurring') return Boolean(task.recurrence && task.recurrence !== 'none');
    return true;
  }

  function sortTasks(tasks, groupKey, settings) {
    const locale = I18N.getLocale(settings.lang);
    const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
    const copy = tasks.slice();

    if (settings.sortBy === 'alpha') {
      copy.sort(function (a, b) {
        return collator.compare(a.title, b.title) || String(a.createdAt).localeCompare(String(b.createdAt));
      });
      return copy;
    }

    if (groupKey === 'completed') {
      copy.sort(function (a, b) {
        return String(b.completedAt || '').localeCompare(String(a.completedAt || '')) || collator.compare(a.title, b.title);
      });
      return copy;
    }

    copy.sort(function (a, b) {
      const ad = a.dueDate || '9999-99-99';
      const bd = b.dueDate || '9999-99-99';
      if (ad !== bd) return ad < bd ? -1 : 1;
      const at = a.dueTime || '99:99';
      const bt = b.dueTime || '99:99';
      if (at !== bt) return at < bt ? -1 : 1;
      const priority = (PRIORITY_WEIGHT[b.priority] || 2) - (PRIORITY_WEIGHT[a.priority] || 2);
      if (priority) return priority;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
    return copy;
  }

  function normalizeView(lists) {
    const type = state.view && state.view.type;
    if (VIEW_TYPES.indexOf(type) === -1) {
      state.view = { type: 'all' };
    } else if (type === 'list' && !lists.some(function (list) { return list.id === state.view.listId; })) {
      state.view = { type: 'all' };
    }
  }

  function buildGroups(tasks, lists, settings) {
    const today = todayStr();
    const view = state.view;
    const listMap = listMapOf(lists);
    const query = state.search.trim();
    const locale = I18N.getLocale(settings.lang);
    const needle = query ? query.toLocaleLowerCase(locale) : '';
    const active = tasks.filter(function (task) { return !task.completed; });
    let pool;

    if (view.type === 'completed') pool = tasks.filter(function (task) { return task.completed; });
    else if (view.type === 'today') pool = active.filter(function (task) { return task.dueDate === today; });
    else if (view.type === 'upcoming') pool = active.filter(function (task) { return task.dueDate && task.dueDate > today; });
    else if (view.type === 'list') pool = active.filter(function (task) { return task.listId === view.listId; });
    else pool = active;

    if (state.filter !== 'all') {
      pool = pool.filter(matchesFilter);
    }

    if (needle) {
      pool = pool.filter(function (task) { return matchesQuery(task, needle, locale, listMap); });
    }

    const buckets = {};
    if (view.type === 'completed') {
      if (pool.length) buckets.completed = pool;
    } else {
      pool.forEach(function (task) {
        const key = getDateGroup(task, today, settings.weekStart);
        if (!buckets[key]) buckets[key] = [];
        buckets[key].push(task);
      });
    }

    const order = view.type === 'completed' ? ['completed'] : GROUP_ORDER;
    return order.filter(function (key) { return buckets[key] && buckets[key].length; }).map(function (key) {
      return { key: key, tasks: sortTasks(buckets[key], key, settings) };
    });
  }

  /* ---------- Sidebar ---------- */

  function updateAppBadge(tasks) {
    if (typeof navigator === 'undefined') return;
    const today = todayStr();
    const list = tasks || DB.getTasks();
    const count = list.filter(function (task) {
      return !task.completed && task.dueDate && task.dueDate <= today;
    }).length;
    try {
      if (count > 0 && typeof navigator.setAppBadge === 'function') {
        const result = navigator.setAppBadge(count);
        if (result && typeof result.catch === 'function') result.catch(function () { /* badge is optional */ });
      } else if (count === 0 && typeof navigator.clearAppBadge === 'function') {
        const result = navigator.clearAppBadge();
        if (result && typeof result.catch === 'function') result.catch(function () { /* badge is optional */ });
      }
    } catch (err) { /* badge is optional */ }
  }

  function renderSidebar(lists, tasks, settings) {
    const today = todayStr();
    const active = tasks.filter(function (task) { return !task.completed; });
    const completed = tasks.filter(function (task) { return task.completed; });
    const counts = {
      all: active.length,
      today: active.filter(function (task) { return task.dueDate === today; }).length,
      upcoming: active.filter(function (task) { return task.dueDate && task.dueDate > today; }).length,
      completed: completed.length
    };

    $$('[data-count]', el.viewNav).forEach(function (badge) {
      badge.textContent = String(counts[badge.dataset.count] || 0);
    });
    $$('.nav-item[data-view]', el.viewNav).forEach(function (button) {
      const isActive = state.view.type === button.dataset.view;
      button.classList.toggle('is-active', isActive);
      if (isActive) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });

    el.listNav.innerHTML = lists.map(function (list) {
      const isActive = state.view.type === 'list' && state.view.listId === list.id;
      const count = active.filter(function (task) { return task.listId === list.id; }).length;
      const name = listDisplayName(list);
      return '<li class="list-row' + (isActive ? ' is-active' : '') + '">' +
        '<button type="button" class="list-link" data-list-id="' + escapeHtml(list.id) + '"' + (isActive ? ' aria-current="page"' : '') + '>' +
          '<span class="dot" style="--dot:' + escapeHtml(list.color) + '" aria-hidden="true"></span>' +
          '<span class="list-link__name">' + escapeHtml(name) + '</span>' +
          '<span class="list-count">' + count + '</span>' +
        '</button>' +
        '<button type="button" class="icon-btn icon-btn--ghost list-edit" data-edit-list="' + escapeHtml(list.id) + '" aria-label="' + escapeHtml(t('nav.moreListAria', { name: name })) + '">' +
          icon('edit') +
        '</button>' +
      '</li>';
    }).join('');
  }

  /* ---------- Task rendering ---------- */

  function taskItemHtml(task, list, settings, today) {
    const overdue = !task.completed && task.dueDate && task.dueDate < today;
    const listName = listDisplayName(list);
    const listColor = list ? list.color : '#7c6cf6';
    const chips = [];

    chips.push('<span class="chip chip--list"><span class="dot" style="--dot:' + escapeHtml(listColor) + '" aria-hidden="true"></span>' + escapeHtml(listName) + '</span>');

    if (task.dueDate) {
      chips.push('<span class="chip chip--date' + (overdue ? ' is-overdue' : '') + '">' + icon('calendar') + escapeHtml(formatShortDate(task.dueDate)) + '</span>');
    }
    if (task.dueTime) {
      chips.push('<span class="chip chip--time">' + icon('clock') + escapeHtml(formatTime(task.dueTime, settings)) + '</span>');
    }
    if (task.recurrence !== 'none') {
      const label = t('task.recurrenceAria', { recurrence: recurrenceLabel(task.recurrence) });
      chips.push('<span class="chip chip--quiet" title="' + escapeHtml(label) + '">' + icon('repeat') + '<span class="sr-only">' + escapeHtml(label) + '</span></span>');
    }
    if (task.priority !== 'normal') {
      const label = t('task.priorityAria', { priority: priorityLabel(task.priority) });
      chips.push('<span class="chip chip--priority-' + escapeHtml(task.priority) + '" title="' + escapeHtml(label) + '">' + icon('flag') + escapeHtml(priorityLabel(task.priority)) + '</span>');
    }
    if (task.subtasks.length) {
      const done = task.subtasks.filter(function (item) { return item.done; }).length;
      chips.push('<span class="chip chip--quiet">' + icon('list-checks') + escapeHtml(t('task.subtasksProgress', { done: done, total: task.subtasks.length })) + '</span>');
    }

    const selecting = state.selectMode;
    const selected = Boolean(state.selectedIds[task.id]);
    const toggleLabel = selecting
      ? t('select.toggleAria', { title: task.title })
      : t(task.completed ? 'task.reopenAria' : 'task.toggleAria', { title: task.title });
    const notes = task.notes ? '<span class="task__notes">' + escapeHtml(task.notes.split(/\r?\n/)[0]) + '</span>' : '';
    const checkButton = selecting
      ? '<button type="button" class="task__check task__select" data-action="select-toggle" data-id="' + escapeHtml(task.id) + '" aria-pressed="' + (selected ? 'true' : 'false') + '" aria-label="' + escapeHtml(toggleLabel) + '">' + icon('check') + '</button>'
      : '<button type="button" class="task__check" data-action="toggle" data-id="' + escapeHtml(task.id) + '" aria-pressed="' + (task.completed ? 'true' : 'false') + '" aria-label="' + escapeHtml(toggleLabel) + '">' + icon('check') + '</button>';
    const mainLabel = selecting ? toggleLabel : t('task.editAria', { title: task.title });

    return '<li class="task' + (task.completed ? ' is-done' : '') + (selecting ? ' is-selecting' : '') + (selected ? ' is-selected' : '') + '" data-id="' + escapeHtml(task.id) + '" data-priority="' + escapeHtml(task.priority) + '">' +
      checkButton +
      '<button type="button" class="task__main" data-action="' + (selecting ? 'select-toggle' : 'edit') + '" data-id="' + escapeHtml(task.id) + '" aria-label="' + escapeHtml(mainLabel) + '">' +
        '<span class="task__title">' + escapeHtml(task.title) + '</span>' +
        notes +
        '<span class="task__meta">' + chips.join('') + '</span>' +
      '</button>' +
      (selecting ? '' : '<button type="button" class="icon-btn icon-btn--ghost task__delete" data-action="delete" data-id="' + escapeHtml(task.id) + '" aria-label="' + escapeHtml(t('task.deleteAria', { title: task.title })) + '">' + icon('trash') + '</button>') +
    '</li>';
  }

  function emptyHtml() {
    const query = state.search.trim();
    let art = 'clipboard';
    let title = '';
    let body = '';
    let action = '';
    let actionLabel = '';
    let actionIcon = 'plus';

    if (query) {
      art = 'search';
      title = t('empty.searchTitle');
      body = t('empty.searchBody', { query: query });
      action = 'clear-search';
      actionLabel = t('search.clear');
      actionIcon = 'x';
    } else if (state.filter !== 'all') {
      art = 'search';
      title = t('filter.emptyTitle');
      body = t('filter.emptyBody');
      action = 'clear-filters';
      actionLabel = t('filter.clear');
      actionIcon = 'x';
    } else if (state.view.type === 'completed') {
      art = 'check-circle';
      title = t('empty.completedTitle');
      body = t('empty.completedBody');
    } else if (state.view.type === 'today') {
      art = 'calendar';
      title = t('empty.todayTitle');
      body = t('empty.todayBody');
      action = 'focus-quick';
      actionLabel = t('empty.addTask');
    } else if (state.view.type === 'upcoming') {
      art = 'clock';
      title = t('empty.upcomingTitle');
      body = t('empty.upcomingBody');
      action = 'focus-quick';
      actionLabel = t('empty.addTask');
    } else if (state.view.type === 'list') {
      title = t('empty.listTitle');
      body = t('empty.listBody');
      action = 'focus-quick';
      actionLabel = t('empty.addTask');
    } else {
      title = t('empty.allTitle');
      body = t('empty.allBody');
      action = 'focus-quick';
      actionLabel = t('empty.addTask');
    }

    return '<div class="empty">' +
      '<div class="empty__art" aria-hidden="true">' + icon(art) + '</div>' +
      '<h2 class="empty__title">' + escapeHtml(title) + '</h2>' +
      '<p class="empty__body">' + escapeHtml(body) + '</p>' +
      (action ? '<div class="empty__actions"><button type="button" class="btn btn--soft" data-action="' + action + '">' + icon(actionIcon) + '<span>' + escapeHtml(actionLabel) + '</span></button></div>' : '') +
    '</div>';
  }

  function renderTaskArea(groups, lists, settings) {
    const today = todayStr();
    const listMap = listMapOf(lists);
    if (!groups.length) {
      el.taskArea.innerHTML = emptyHtml();
      return;
    }
    el.taskArea.innerHTML = groups.map(function (group) {
      const label = t('group.' + group.key);
      return '<section class="task-group" data-group="' + group.key + '" aria-labelledby="group-' + group.key + '">' +
        '<header class="task-group__head">' +
          '<span class="task-group__dot" aria-hidden="true"></span>' +
          '<h2 class="task-group__title" id="group-' + group.key + '">' + escapeHtml(label) + '</h2>' +
          '<span class="task-group__count">' + group.tasks.length + '</span>' +
          '<span class="task-group__line" aria-hidden="true"></span>' +
          (group.key === 'overdue' ? '<button type="button" class="btn btn--soft task-group__action" data-action="move-overdue">' + icon('calendar') + '<span>' + escapeHtml(t('group.moveOverdue')) + '</span></button>' : '') +
        '</header>' +
        '<ul class="task-list" role="list">' +
          group.tasks.map(function (task) { return taskItemHtml(task, listMap[task.listId], settings, today); }).join('') +
        '</ul>' +
      '</section>';
    }).join('');
  }

  function renderHero(groups, lists, tasks, settings) {
    const view = state.view;
    const today = todayStr();
    const active = tasks.filter(function (task) { return !task.completed; });
    const completedCount = tasks.length - active.length;
    const query = state.search.trim();
    let titleHtml;
    let kicker = formatHeroDate();
    let subtitle;

    if (view.type === 'list') {
      const list = lists.find(function (item) { return item.id === view.listId; }) || lists[0];
      titleHtml = '<span class="dot" style="--dot:' + escapeHtml(list ? list.color : '#7c6cf6') + '" aria-hidden="true"></span><span>' + escapeHtml(listDisplayName(list)) + '</span>';
      kicker = t('view.listKicker');
      const count = active.filter(function (task) { return task.listId === view.listId; }).length;
      subtitle = t('view.openCount', { count: count });
    } else if (view.type === 'today') {
      const count = active.filter(function (task) { return task.dueDate === today; }).length;
      titleHtml = escapeHtml(t('view.today.title'));
      subtitle = count > 0 ? t('view.openCount', { count: count }) : t('view.today.subtitle');
    } else if (view.type === 'upcoming') {
      const count = active.filter(function (task) { return task.dueDate && task.dueDate > today; }).length;
      titleHtml = escapeHtml(t('view.upcoming.title'));
      subtitle = count > 0 ? t('view.openCount', { count: count }) : t('view.upcoming.subtitle');
    } else if (view.type === 'completed') {
      titleHtml = escapeHtml(t('view.completed.title'));
      subtitle = t('view.completedCount', { count: completedCount });
    } else {
      titleHtml = escapeHtml(t('view.all.title'));
      subtitle = active.length > 0 ? t('view.openCount', { count: active.length }) : t('view.all.subtitle');
    }

    if (query) {
      const visible = groups.reduce(function (sum, group) { return sum + group.tasks.length; }, 0);
      subtitle = t('view.searchCount', { query: query, count: visible });
    }

    el.viewKicker.textContent = kicker;
    el.viewTitle.innerHTML = titleHtml;
    el.viewSubtitle.textContent = subtitle;
  }

  function quickDueDateFor(key) {
    const today = todayStr();
    if (key === 'today') return today;
    if (key === 'tomorrow') return addDaysStr(today, 1);
    if (key === 'nextWeek') return addDaysStr(today, 7);
    return null;
  }

  function updateQuickDateChips() {
    if (!el.quickDateChips) return;
    $$('.quick-date-chip', el.quickDateChips).forEach(function (chip) {
      const on = chip.dataset.quickDate === state.quickDueKey;
      chip.classList.toggle('is-active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function selectedTaskList() {
    return Object.keys(state.selectedIds).map(function (id) { return DB.getTask(id); }).filter(Boolean);
  }

  function renderSelectUI() {
    const on = state.selectMode;
    const selected = selectedTaskList();
    const activeCount = selected.filter(function (task) { return !task.completed; }).length;
    const completedCount = selected.filter(function (task) { return task.completed; }).length;
    if (el.selectModeBtn) {
      el.selectModeBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.selectModeBtn.classList.toggle('is-active', on);
    }
    if (el.selectModeLabel) el.selectModeLabel.textContent = t(on ? 'select.done' : 'select.toggle');
    if (!el.bulkBar) return;
    el.bulkBar.hidden = !on;
    el.bulkCount.textContent = t('select.selectedCount', { count: selected.length });
    el.bulkCompleteBtn.disabled = activeCount === 0;
    el.bulkRestoreBtn.disabled = completedCount === 0;
    el.bulkDeleteBtn.disabled = selected.length === 0;
  }

  function toggleSelectMode(force) {
    state.selectMode = force === undefined ? !state.selectMode : Boolean(force);
    if (!state.selectMode) state.selectedIds = {};
    renderAll();
  }

  function toggleSelected(id) {
    if (!DB.getTask(id)) return;
    if (state.selectedIds[id]) delete state.selectedIds[id];
    else state.selectedIds[id] = true;
    renderMain();
    renderSelectUI();
  }

  function renderQuickAdd(lists, settings) {
    setSelectOptions(el.quickListSelect, lists.map(function (list) {
      return { value: list.id, label: listDisplayName(list) };
    }), getQuickTargetId(lists, settings));
    updateQuickMeta();
    updateQuickDateChips();
  }

  function updateQuickMeta() {
    const lists = DB.getLists();
    const target = lists.find(function (list) { return list.id === el.quickListSelect.value; }) || lists.find(function (list) { return list.id === getQuickTargetId(lists); });
    if (!target) return;
    el.quickListDot.style.setProperty('--dot', target.color);
    const key = state.view.type === 'today' ? 'quick.hintToday' : 'quick.hint';
    el.quickHint.textContent = t(key, { list: listDisplayName(target) });
  }

  function updateSearchClear() {
    el.searchClearBtn.hidden = el.searchInput.value.length === 0;
  }

  function clearSearch() {
    state.search = '';
    el.searchInput.value = '';
    updateSearchClear();
    renderMain();
    el.searchInput.focus();
  }

  function renderFilterUI() {
    if (!el.quickFilters) return;
    $$('[data-filter]', el.quickFilters).forEach(function (button) {
      const on = button.dataset.filter === state.filter;
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      button.classList.toggle('is-active', on);
    });
  }

  function setQuickFilter(key) {
    state.filter = ['all', 'important', 'recurring'].indexOf(key) !== -1 ? key : 'all';
    renderFilterUI();
    renderMain();
  }

  /* ---------- Theme, language, top bar ---------- */

  function applyLanguageAndTranslations(settings) {
    I18N.setLanguage(settings.lang);
    document.documentElement.lang = settings.lang;
    document.documentElement.dir = I18N.getDir(settings.lang);
    I18N.applyTranslations(document);
    document.title = t('app.title');
  }

  function applyTheme(settings) {
    const cfg = settings || DB.getSettings();
    const isDark = cfg.theme !== 'light';
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    el.themeColorMeta.setAttribute('content', isDark ? '#0b0f19' : '#f4f5fb');
    el.themeIconUse.setAttribute('href', isDark ? '#i-sun' : '#i-moon');
    const label = t(isDark ? 'theme.toLight' : 'theme.toDark');
    el.themeBtn.setAttribute('aria-label', label);
    el.themeBtn.setAttribute('title', label);
  }

  function updateSpeakButton() {
    const on = state.speaking;
    el.speakBtn.classList.toggle('is-speaking', on);
    el.speakIconUse.setAttribute('href', on ? '#i-stop' : '#i-volume');
    const label = t(on ? 'speak.stopAria' : 'speak.startAria');
    el.speakBtn.setAttribute('aria-label', label);
    el.speakBtn.setAttribute('title', label);
  }

  function renderSettingsValues(settings, lists) {
    el.settingsLangSelect.value = settings.lang;
    setSelectOptions(el.settingsStartList, lists.map(function (list) {
      return { value: list.id, label: listDisplayName(list) };
    }), settings.startList);
    el.settingsSort.value = settings.sortBy;
    el.settingsSummaryTime.value = settings.dailySummaryTime;
    el.settingsNotifySound.checked = settings.notifySound !== false;
    el.settingsNotifyVibrate.checked = settings.notifyVibrate !== false;
    el.settingsNotifySpeak.checked = Boolean(settings.notifySpeak);
    $$('.segmented[data-setting]', el.settingsDialog).forEach(function (group) {
      const key = group.dataset.setting;
      $$('.segmented__btn', group).forEach(function (button) {
        button.setAttribute('aria-pressed', button.dataset.value === settings[key] ? 'true' : 'false');
      });
    });
    el.appVersion.textContent = t('settings.version', { version: DB.VERSION });
    updateNotifUI();
  }

  function renderMain(settingsArg, listsArg, tasksArg) {
    const settings = settingsArg || DB.getSettings();
    const lists = listsArg || DB.getLists();
    const tasks = tasksArg || DB.getTasks();
    normalizeView(lists);
    const groups = buildGroups(tasks, lists, settings);
    renderHero(groups, lists, tasks, settings);
    renderTaskArea(groups, lists, settings);
  }

  function renderAll() {
    const settings = DB.getSettings();
    const lists = DB.getLists();
    const tasks = DB.getTasks();
    normalizeView(lists);
    applyLanguageAndTranslations(settings);
    applyTheme(settings);
    renderSidebar(lists, tasks, settings);
    updateAppBadge(tasks);
    renderFilterUI();
    renderMain(settings, lists, tasks);
    renderSelectUI();
    renderQuickAdd(lists, settings);
    renderSettingsValues(settings, lists);
    if (el.summaryDialog && el.summaryDialog.open) renderSummaryModal();
    updateSpeakButton();
    setListeningUI(state.listening);
    syncSidebarUI();
    state.lastRenderedDay = todayStr();
  }

  /* ---------- Sidebar state ---------- */

  function isDesktop() {
    return desktopMq.matches;
  }

  function readSidebarPref() {
    try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch (err) { return false; }
  }

  function writeSidebarPref(collapsed) {
    try { localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0'); } catch (err) { /* ignore */ }
  }

  function syncSidebarUI() {
    const desktop = isDesktop();
    const collapsed = document.body.classList.contains('sidebar-collapsed');
    const open = document.body.classList.contains('sidebar-open');
    const hidden = desktop ? collapsed : !open;
    el.sidebar.inert = hidden;
    el.sidebar.setAttribute('aria-hidden', hidden ? 'true' : 'false');
    el.menuBtn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
    el.sidebarOverlay.hidden = desktop || !open;
  }

  function closeSidebarOnMobile() {
    if (isDesktop()) return;
    const wasOpen = document.body.classList.contains('sidebar-open');
    document.body.classList.remove('sidebar-open');
    syncSidebarUI();
    if (wasOpen) el.menuBtn.focus();
  }

  function toggleSidebar() {
    if (isDesktop()) {
      const collapsed = document.body.classList.toggle('sidebar-collapsed');
      writeSidebarPref(collapsed);
      syncSidebarUI();
    } else {
      const open = document.body.classList.toggle('sidebar-open');
      syncSidebarUI();
      if (open) window.setTimeout(function () { el.sidebarCloseBtn.focus(); }, 40);
    }
  }

  function navigate(view) {
    if (!view || VIEW_TYPES.indexOf(view.type) === -1) view = { type: 'all' };
    if (view.type === 'list') {
      const list = DB.getList(view.listId);
      if (!list) view = { type: 'all' };
      else state.quickListId = view.listId;
    }
    state.view = view;
    state.selectMode = false;
    state.selectedIds = {};
    stopSpeaking();
    closeSidebarOnMobile();
    renderAll();
    try {
      window.scrollTo({ top: 0, behavior: reducedMotionMq.matches ? 'auto' : 'smooth' });
    } catch (err) { window.scrollTo(0, 0); }
  }

  /* ---------- Toast, storage and small UI helpers ---------- */

  function toast(message, type, duration, action) {
    if (!el.toastRegion) return;
    const kind = ['success', 'error', 'info', 'reminder'].indexOf(type) !== -1 ? type : 'info';
    const node = document.createElement('div');
    node.className = 'toast toast--' + kind;
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');

    const iconWrap = document.createElement('span');
    iconWrap.className = 'toast__icon';
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.innerHTML = icon(TOAST_ICONS[kind]);

    const messageEl = document.createElement('span');
    messageEl.className = 'toast__msg';
    messageEl.textContent = message;

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast__close';
    close.setAttribute('aria-label', t('common.close'));
    close.innerHTML = icon('x');

    let removed = false;
    function remove() {
      if (removed || !node.isConnected) return;
      removed = true;
      node.classList.add('is-leaving');
      window.setTimeout(function () { node.remove(); }, 190);
    }

    close.addEventListener('click', remove);
    node.appendChild(iconWrap);
    node.appendChild(messageEl);
    if (action && action.label) {
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'toast__action';
      actionBtn.textContent = action.label;
      actionBtn.addEventListener('click', function () {
        remove();
        if (typeof action.onClick === 'function') action.onClick();
      });
      node.appendChild(actionBtn);
    }
    node.appendChild(close);
    el.toastRegion.appendChild(node);
    while (el.toastRegion.children.length > 3) el.toastRegion.firstElementChild.remove();
    window.setTimeout(remove, duration || 3200);
  }

  function showUndoToast(message, type, undoFn) {
    toast(message, type || 'success', 5000, {
      label: t('undo.action'),
      onClick: function () {
        try {
          undoFn();
          renderAll();
          toast(t('undo.done'), 'info');
          warnStorage();
        } catch (err) {
          toast(t('error.generic'), 'error');
        }
      }
    });
  }

  function warnStorage() {
    if (!DB.isStorageAvailable()) {
      if (!state.storageWarned) {
        state.storageWarned = true;
        toast(t('error.storage'), 'error', 6500);
      }
    } else {
      state.storageWarned = false;
    }
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function bindDialogBackdrop(dialog) {
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) dialog.close();
    });
  }

  function showFieldError(input, errorEl, message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
    input.classList.add('is-invalid');
    input.setAttribute('aria-invalid', 'true');
    try { input.focus(); } catch (err) { /* ignore */ }
  }

  function clearFieldError(input, errorEl) {
    errorEl.textContent = '';
    errorEl.hidden = true;
    input.classList.remove('is-invalid');
    input.removeAttribute('aria-invalid');
  }

  /* ---------- Confirm dialog ---------- */

  function confirmAction(options) {
    const opts = options || {};
    return new Promise(function (resolve) {
      if (state.confirmResolver) {
        const previous = state.confirmResolver;
        state.confirmResolver = null;
        previous(false);
      }
      state.confirmResolver = resolve;
      const danger = opts.danger !== false;
      el.confirmTitle.textContent = opts.title || '';
      el.confirmBody.textContent = opts.body || '';
      el.confirmOkBtn.textContent = opts.confirmText || t('common.confirm');
      el.confirmOkBtn.classList.toggle('btn--danger', danger);
      el.confirmOkBtn.classList.toggle('btn--primary', !danger);
      if (!el.confirmDialog.open) el.confirmDialog.showModal();
      window.setTimeout(function () {
        (danger ? el.confirmCancelBtn : el.confirmOkBtn).focus();
      }, 30);
    });
  }

  function resolveConfirm(value) {
    const resolver = state.confirmResolver;
    state.confirmResolver = null;
    if (el.confirmDialog.open) el.confirmDialog.close();
    if (resolver) resolver(Boolean(value));
  }

  /* ---------- Task dialog ---------- */

  function updateTaskReminderHint() {
    let key = 'task.reminderHintNoDate';
    if (el.taskDueDate.value) key = el.taskDueTime.value ? 'task.reminderHintTime' : 'task.reminderHintNoTime';
    el.taskReminderHint.textContent = t(key);
  }

  function updateSubtaskCount() {
    const total = state.subtasksDraft.length;
    if (!total) {
      el.subtaskCount.textContent = '';
      return;
    }
    const done = state.subtasksDraft.filter(function (item) { return item.done; }).length;
    el.subtaskCount.textContent = t('task.subtasksProgress', { done: done, total: total });
  }

  function renderSubtasksDraft() {
    el.subtaskList.innerHTML = state.subtasksDraft.map(function (item, index) {
      return '<li class="subtask-row' + (item.done ? ' is-done' : '') + '" data-subtask-index="' + index + '">' +
        '<input type="checkbox" data-subtask-toggle="' + index + '"' + (item.done ? ' checked' : '') + ' aria-label="' + escapeHtml(item.text) + '">' +
        '<span class="subtask-row__text">' + escapeHtml(item.text) + '</span>' +
        '<button type="button" class="icon-btn icon-btn--ghost subtask-row__remove" data-subtask-remove="' + index + '" aria-label="' + escapeHtml(t('task.removeSubtaskAria', { text: item.text })) + '">' + icon('x') + '</button>' +
      '</li>';
    }).join('');
    updateSubtaskCount();
  }

  function addSubtaskFromInput() {
    const text = el.subtaskInput.value.trim();
    if (!text) {
      el.subtaskInput.focus();
      return;
    }
    state.subtasksDraft.push({ id: DB.uid('sub'), text: text.slice(0, 200), done: false });
    el.subtaskInput.value = '';
    renderSubtasksDraft();
    el.subtaskInput.focus();
  }

  function openTaskDialog(taskId) {
    const lists = DB.getLists();
    const task = taskId ? DB.getTask(taskId) : null;
    if (taskId && !task) return;

    state.editingTaskId = task ? task.id : null;
    state.subtasksDraft = task ? task.subtasks.map(function (item) { return { id: item.id, text: item.text, done: Boolean(item.done) }; }) : [];

    el.taskDialogTitle.textContent = t(task ? 'task.editTitle' : 'task.newTitle');
    el.taskTitle.value = task ? task.title : '';
    clearFieldError(el.taskTitle, el.taskTitleError);
    el.taskNotes.value = task ? task.notes : '';
    setSelectOptions(el.taskList, lists.map(function (list) {
      return { value: list.id, label: listDisplayName(list) };
    }), task ? task.listId : getQuickTargetId(lists));
    el.taskDueDate.value = task && task.dueDate ? task.dueDate : '';
    el.taskDueTime.value = task && task.dueTime ? task.dueTime : '';
    el.taskDueTime.disabled = !el.taskDueDate.value;
    el.taskRecurrence.value = task ? task.recurrence : 'none';
    el.taskPriority.value = task ? task.priority : 'normal';
    el.deleteTaskBtn.hidden = !task;
    el.subtaskInput.value = '';
    renderSubtasksDraft();
    updateTaskReminderHint();

    if (!el.taskDialog.open) el.taskDialog.showModal();
    window.setTimeout(function () { el.taskTitle.focus(); }, 40);
  }

  function submitTaskForm(event) {
    event.preventDefault();
    const title = el.taskTitle.value.trim();
    if (!title) {
      showFieldError(el.taskTitle, el.taskTitleError, t('task.titleRequired'));
      return;
    }

    const leftover = el.subtaskInput.value.trim();
    if (leftover) {
      state.subtasksDraft.push({ id: DB.uid('sub'), text: leftover.slice(0, 200), done: false });
      el.subtaskInput.value = '';
    }

    const dueDate = el.taskDueDate.value || null;
    const dueTime = dueDate ? (el.taskDueTime.value || null) : null;
    const payload = {
      title: title,
      notes: el.taskNotes.value.trim(),
      listId: el.taskList.value,
      dueDate: dueDate,
      dueTime: dueTime,
      recurrence: el.taskRecurrence.value,
      priority: el.taskPriority.value,
      subtasks: state.subtasksDraft.map(function (item) {
        return { id: item.id, text: item.text, done: Boolean(item.done) };
      })
    };

    try {
      if (state.editingTaskId) {
        const previous = DB.getTask(state.editingTaskId);
        if (previous && previous.dueDate === dueDate && previous.recurrence === payload.recurrence && previous.recurrenceAnchor) {
          payload.recurrenceAnchor = previous.recurrenceAnchor;
        }
        DB.updateTask(state.editingTaskId, payload);
        toast(t('task.updated'), 'success');
      } else {
        DB.addTask(payload);
        toast(t('task.created'), 'success');
      }
      el.taskDialog.close();
      state.editingTaskId = null;
      state.subtasksDraft = [];
      renderAll();
      warnStorage();
    } catch (err) {
      if (err && err.code === 'TASK_TITLE_REQUIRED') showFieldError(el.taskTitle, el.taskTitleError, t('task.titleRequired'));
      else toast(t('error.generic'), 'error');
    }
  }

  function toggleTask(id) {
    const task = DB.getTask(id);
    if (!task) return;

    if (!task.completed) {
      const updated = DB.updateTask(id, { completed: true });
      let nextTask = null;
      if (updated.recurrence !== 'none') {
        const nextDate = nextOccurrence(updated, todayStr());
        if (nextDate) nextTask = DB.addTask(nextRecurringInput(updated, nextDate));
      }
      renderAll();
      showUndoToast(
        nextTask ? t('task.recurred', { date: formatLongDate(nextTask.dueDate) }) : t('task.completed'),
        'success',
        function () {
          if (DB.getTask(id)) DB.updateTask(id, { completed: false });
          if (nextTask) {
            const created = DB.getTask(nextTask.id);
            if (created && !created.completed) DB.deleteTask(nextTask.id);
          }
        }
      );
    } else {
      DB.updateTask(id, { completed: false });
      renderAll();
      showUndoToast(t('task.reopened'), 'info', function () {
        if (DB.getTask(id)) DB.updateTask(id, { completed: true });
      });
    }
    warnStorage();
  }

  async function requestDeleteTask(id) {
    const task = DB.getTask(id);
    if (!task) return;
    const confirmed = await confirmAction({
      title: t('task.deleteConfirmTitle'),
      body: t('task.deleteConfirmBody', { title: task.title }),
      confirmText: t('common.delete'),
      danger: true
    });
    if (!confirmed) return;
    try {
      const index = DB.getTasks().findIndex(function (item) { return item.id === id; });
      const removed = DB.deleteTask(id);
      if (el.taskDialog.open && state.editingTaskId === id) el.taskDialog.close();
      delete state.selectedIds[id];
      renderAll();
      showUndoToast(t('task.deleted'), 'success', function () {
        DB.restoreTask(removed, index);
      });
      warnStorage();
    } catch (err) {
      toast(t('error.generic'), 'error');
    }
  }

  /* ---------- Overdue move, bulk actions and undo ---------- */

  function moveOverdueToToday() {
    const today = todayStr();
    const overdue = DB.getTasks().filter(function (task) {
      return !task.completed && task.dueDate && task.dueDate < today;
    });
    if (!overdue.length) return;
    const previous = overdue.map(function (task) {
      return { id: task.id, dueDate: task.dueDate, recurrenceAnchor: task.recurrenceAnchor };
    });
    overdue.forEach(function (task) {
      const patch = { dueDate: today };
      if (task.recurrenceAnchor) patch.recurrenceAnchor = task.recurrenceAnchor;
      DB.updateTask(task.id, patch);
    });
    renderAll();
    showUndoToast(t('group.movedToToday', { count: overdue.length }), 'success', function () {
      previous.forEach(function (item) {
        if (!DB.getTask(item.id)) return;
        const patch = { dueDate: item.dueDate };
        if (item.recurrenceAnchor) patch.recurrenceAnchor = item.recurrenceAnchor;
        DB.updateTask(item.id, patch);
      });
    });
    warnStorage();
  }

  function bulkCompleteSelected() {
    const selected = selectedTaskList();
    if (!selected.length) return;
    const undo = [];
    selected.forEach(function (task) {
      if (task.completed) return;
      const updated = DB.updateTask(task.id, { completed: true });
      let nextTask = null;
      if (updated.recurrence !== 'none') {
        const nextDate = nextOccurrence(updated, todayStr());
        if (nextDate) nextTask = DB.addTask(nextRecurringInput(updated, nextDate));
      }
      undo.push({ id: task.id, nextId: nextTask ? nextTask.id : null });
    });
    if (!undo.length) {
      toast(t('select.noneActive'), 'info');
      return;
    }
    state.selectMode = false;
    state.selectedIds = {};
    renderAll();
    showUndoToast(t('select.completedToast', { count: undo.length }), 'success', function () {
      undo.forEach(function (item) {
        if (DB.getTask(item.id)) DB.updateTask(item.id, { completed: false });
        if (item.nextId) {
          const created = DB.getTask(item.nextId);
          if (created && !created.completed) DB.deleteTask(item.nextId);
        }
      });
    });
    warnStorage();
  }

  function bulkRestoreSelected() {
    const selected = selectedTaskList();
    if (!selected.length) return;
    const undone = [];
    selected.forEach(function (task) {
      if (!task.completed) return;
      DB.updateTask(task.id, { completed: false });
      undone.push(task.id);
    });
    if (!undone.length) {
      toast(t('select.noneCompleted'), 'info');
      return;
    }
    state.selectMode = false;
    state.selectedIds = {};
    renderAll();
    showUndoToast(t('select.restoredToast', { count: undone.length }), 'info', function () {
      undone.forEach(function (id) {
        if (DB.getTask(id)) DB.updateTask(id, { completed: true });
      });
    });
    warnStorage();
  }

  function bulkDeleteSelected() {
    const ids = Object.keys(state.selectedIds);
    if (!ids.length) return;
    const removed = [];
    DB.getTasks().forEach(function (task, index) {
      if (state.selectedIds[task.id]) removed.push({ task: task, index: index });
    });
    if (!removed.length) return;
    removed.forEach(function (item) { DB.deleteTask(item.task.id); });
    state.selectMode = false;
    state.selectedIds = {};
    renderAll();
    showUndoToast(t('select.deletedToast', { count: removed.length }), 'success', function () {
      removed.forEach(function (item) { DB.restoreTask(item.task, item.index); });
    });
    warnStorage();
  }

  /* ---------- List dialog ---------- */

  function renderSwatches() {
    el.colorSwatches.innerHTML = DB.LIST_COLORS.map(function (color) {
      const key = COLOR_KEYS[color] || 'list.colorLabel';
      return '<button type="button" class="swatch" style="--swatch:' + color + '" data-color="' + color + '" aria-pressed="' + (color === state.listColor ? 'true' : 'false') + '" aria-label="' + escapeHtml(t(key)) + '"></button>';
    }).join('');
  }

  function openListDialog(listId) {
    const list = listId ? DB.getList(listId) : null;
    if (listId && !list) return;
    const lists = DB.getLists();

    state.editingListId = list ? list.id : null;
    state.listColor = list ? list.color : DB.LIST_COLORS[lists.length % DB.LIST_COLORS.length];

    el.listDialogTitle.textContent = t(list ? 'list.editTitle' : 'list.newTitle');
    el.listName.value = list ? listDisplayName(list) : '';
    clearFieldError(el.listName, el.listNameError);
    el.deleteListBtn.hidden = !list || list.isDefault;
    el.listDefaultHint.hidden = !list || !list.isDefault;
    renderSwatches();

    if (!el.listDialog.open) el.listDialog.showModal();
    window.setTimeout(function () { el.listName.focus(); }, 40);
  }

  function submitListForm(event) {
    event.preventDefault();
    const name = el.listName.value.trim();
    if (!name) {
      showFieldError(el.listName, el.listNameError, t('list.nameRequired'));
      return;
    }

    const lists = DB.getLists();
    const folded = foldName(name);
    const duplicate = lists.some(function (list) {
      return list.id !== state.editingListId && foldName(listDisplayName(list)) === folded;
    });
    if (duplicate) {
      showFieldError(el.listName, el.listNameError, t('list.nameExists'));
      return;
    }

    try {
      if (state.editingListId) {
        const previous = DB.getList(state.editingListId);
        const patch = { name: name, color: state.listColor };
        if (previous && previous.isDefault) {
          const defaultName = previous.nameKey ? t(previous.nameKey) : null;
          patch.nameKey = previous.nameKey && name === defaultName ? previous.nameKey : null;
        }
        DB.updateList(state.editingListId, patch);
        toast(t('list.updated'), 'success');
      } else {
        DB.addList({ name: name, color: state.listColor });
        toast(t('list.created'), 'success');
      }
      el.listDialog.close();
      state.editingListId = null;
      renderAll();
      warnStorage();
    } catch (err) {
      if (err && err.code === 'LIST_NAME_REQUIRED') showFieldError(el.listName, el.listNameError, t('list.nameRequired'));
      else if (err && err.code === 'LIST_NAME_EXISTS') showFieldError(el.listName, el.listNameError, t('list.nameExists'));
      else toast(t('error.generic'), 'error');
    }
  }

  async function requestDeleteList() {
    const list = state.editingListId ? DB.getList(state.editingListId) : null;
    if (!list) return;
    if (list.isDefault) {
      toast(t('list.defaultProtected'), 'info');
      return;
    }
    const confirmed = await confirmAction({
      title: t('list.deleteConfirmTitle'),
      body: t('list.deleteConfirmBody', { name: listDisplayName(list) }),
      confirmText: t('common.delete'),
      danger: true
    });
    if (!confirmed) return;
    try {
      DB.deleteList(list.id);
      if (state.view.type === 'list' && state.view.listId === list.id) state.view = { type: 'all' };
      if (state.quickListId === list.id) state.quickListId = null;
      el.listDialog.close();
      state.editingListId = null;
      renderAll();
      toast(t('list.deleted'), 'success', 4200);
      warnStorage();
    } catch (err) {
      if (err && err.code === 'LIST_DEFAULT_PROTECTED') toast(t('list.defaultProtected'), 'info');
      else toast(t('error.generic'), 'error');
    }
  }

  /* ---------- Quick add ---------- */

  function wouldTaskBeVisible(task, lists) {
    const view = state.view;
    const today = todayStr();
    if (view.type === 'completed') return false;
    if (view.type === 'today' && task.dueDate !== today) return false;
    if (view.type === 'upcoming' && !(task.dueDate && task.dueDate > today)) return false;
    if (view.type === 'list' && task.listId !== view.listId) return false;
    if (!matchesFilter(task)) return false;
    const query = state.search.trim();
    if (query) {
      const locale = I18N.getLocale(DB.getSettings().lang);
      if (!matchesQuery(task, query.toLocaleLowerCase(locale), locale, listMapOf(lists))) return false;
    }
    return true;
  }

  function submitQuickAdd() {
    if (state.recognition) stopVoiceAdd(false);
    const title = el.quickAddInput.value.trim();
    if (!title) {
      toast(t('quick.titleRequired'), 'error');
      el.quickAddInput.focus();
      return;
    }

    const lists = DB.getLists();
    const today = todayStr();
    const isTodayView = state.view.type === 'today';
    const quickDueDate = quickDueDateFor(state.quickDueKey);
    try {
      const task = DB.addTask({
        title: title,
        listId: getQuickTargetId(lists),
        dueDate: quickDueDate || (isTodayView ? today : null)
      });
      el.quickAddInput.value = '';
      if (!wouldTaskBeVisible(task, lists)) {
        state.view = { type: 'all' };
        state.search = '';
        state.filter = 'all';
        el.searchInput.value = '';
        updateSearchClear();
      }
      renderAll();
      if (quickDueDate) toast(t('quick.addedDated', { date: formatShortDate(quickDueDate) }), 'success');
      else toast(t(isTodayView ? 'quick.addedToday' : 'quick.added'), 'success');
      warnStorage();
    } catch (err) {
      if (err && err.code === 'TASK_TITLE_REQUIRED') toast(t('quick.titleRequired'), 'error');
      else toast(t('error.generic'), 'error');
    }
  }

  /* ---------- Voice add ---------- */

  function setListeningUI(on) {
    state.listening = Boolean(on);
    if (!el.quickAddForm) return;
    el.quickAddForm.classList.toggle('is-listening', state.listening);
    el.quickVoiceIconUse.setAttribute('href', state.listening ? '#i-stop' : '#i-mic');
    const label = t(state.listening ? 'quick.voiceStop' : 'quick.voice');
    el.quickVoiceBtn.setAttribute('aria-label', label);
    el.quickVoiceBtn.setAttribute('title', label);
    el.quickAddInput.placeholder = t(state.listening ? 'quick.listening' : 'quick.placeholder');
  }

  function startVoiceAdd() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      toast(t('quick.voiceUnsupported'), 'info');
      return;
    }
    if (state.recognition) {
      stopVoiceAdd(true);
      return;
    }

    let recognition;
    try { recognition = new Recognition(); } catch (err) { toast(t('quick.voiceUnsupported'), 'info'); return; }
    recognition.lang = I18N.getLocale(DB.getSettings().lang);
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    state.recognition = recognition;
    state.voiceHadError = false;
    state.voiceGotResult = false;
    state.voiceSubmitOnEnd = true;

    recognition.onstart = function () {
      if (state.recognition === recognition) setListeningUI(true);
    };
    recognition.onresult = function (event) {
      if (state.recognition !== recognition) return;
      let transcript = '';
      for (let i = 0; i < event.results.length; i += 1) transcript += event.results[i][0].transcript;
      transcript = transcript.trim();
      if (transcript) {
        el.quickAddInput.value = transcript;
        state.voiceGotResult = true;
      }
    };
    recognition.onerror = function (event) {
      if (state.recognition !== recognition) return;
      state.voiceHadError = true;
      const code = event && event.error;
      if (code === 'not-allowed' || code === 'service-not-allowed') toast(t('quick.voiceDenied'), 'error');
      else if (code !== 'aborted') toast(t('quick.voiceError'), 'error');
    };
    recognition.onend = function () {
      if (state.recognition !== recognition) return;
      const shouldSubmit = state.voiceSubmitOnEnd && !state.voiceHadError && state.voiceGotResult;
      state.recognition = null;
      state.voiceSubmitOnEnd = false;
      setListeningUI(false);
      if (shouldSubmit) submitQuickAdd();
    };

    try {
      recognition.start();
    } catch (err) {
      state.recognition = null;
      setListeningUI(false);
      toast(t('quick.voiceError'), 'error');
    }
  }

  function stopVoiceAdd(submit) {
    const recognition = state.recognition;
    if (!recognition) return;
    state.voiceSubmitOnEnd = Boolean(submit);
    try {
      if (submit) recognition.stop();
      else recognition.abort();
    } catch (err) {
      try { recognition.abort(); } catch (ignore) { /* ignore */ }
    }
  }

  /* ---------- Read aloud ---------- */

  function getSynth() {
    if (typeof window.speechSynthesis === 'undefined' || typeof window.SpeechSynthesisUtterance === 'undefined') return null;
    return window.speechSynthesis;
  }

  function stopSpeaking() {
    const synth = getSynth();
    state.speakSession += 1;
    if (synth) {
      try { synth.cancel(); } catch (err) { /* ignore */ }
    }
    state.speaking = false;
    if (el.speakBtn) {
      el.speakBtn.classList.remove('is-speaking');
      el.speakIconUse.setAttribute('href', '#i-volume');
      const label = t('speak.startAria');
      el.speakBtn.setAttribute('aria-label', label);
      el.speakBtn.setAttribute('title', label);
    }
  }

  function toggleReadAloud() {
    const synth = getSynth();
    if (!synth) {
      toast(t('speak.unsupported'), 'info');
      return;
    }
    if (state.speaking) {
      stopSpeaking();
      return;
    }

    const settings = DB.getSettings();
    const lists = DB.getLists();
    const tasks = DB.getTasks();
    normalizeView(lists);
    const groups = buildGroups(tasks, lists, settings);
    const count = groups.reduce(function (sum, group) { return sum + group.tasks.length; }, 0);
    if (!count) {
      toast(t('speak.empty'), 'info');
      return;
    }

    const lines = [t('speak.intro', { count: count })];
    groups.forEach(function (group) {
      lines.push(t('group.' + group.key) + '.');
      group.tasks.forEach(function (task) {
        lines.push((task.completed ? t('speak.completedPrefix', { title: task.title }) : task.title) + '.');
      });
    });

    const utterance = new window.SpeechSynthesisUtterance(lines.join(' '));
    utterance.lang = I18N.getLocale(settings.lang);
    utterance.rate = 1;
    utterance.pitch = 1;
    const session = state.speakSession + 1;
    state.speakSession = session;
    const finish = function () {
      if (state.speakSession !== session) return;
      state.speaking = false;
      updateSpeakButton();
    };
    utterance.onend = finish;
    utterance.onerror = finish;

    try {
      synth.cancel();
      synth.speak(utterance);
      state.speaking = true;
      updateSpeakButton();
    } catch (err) {
      state.speaking = false;
      updateSpeakButton();
      toast(t('speak.unsupported'), 'info');
    }
  }

  /* ---------- Notifications & reminders ---------- */

  function notificationSupported() {
    return typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext !== false;
  }

  async function sendSystemNotification(title, body, tag) {
    if (!notificationSupported() || Notification.permission !== 'granted') return false;
    const options = {
      body: body,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: tag || 'taskflow',
      renotify: false
    };
    try {
      if (state.swRegistration && typeof state.swRegistration.showNotification === 'function') {
        await state.swRegistration.showNotification(title, options);
        return true;
      }
      const notification = new Notification(title, options);
      notification.onclick = function () {
        try { window.focus(); } catch (err) { /* ignore */ }
        notification.close();
      };
      return true;
    } catch (err) {
      return false;
    }
  }

  function playReminderBeep() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      if (!state.audioCtx) state.audioCtx = new AudioCtx();
      const ctx = state.audioCtx;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') ctx.resume();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(660, now + 0.14);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.32);
    } catch (err) { /* audio is optional */ }
  }

  function vibrateDevice() {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    try { navigator.vibrate([180, 90, 180]); } catch (err) { /* ignore */ }
  }

  function speakReminder(text) {
    const synth = getSynth();
    if (!synth || !text) return;
    if (state.speaking) stopSpeaking();
    try {
      const utterance = new window.SpeechSynthesisUtterance(text);
      utterance.lang = I18N.getLocale(DB.getSettings().lang);
      utterance.rate = 1;
      utterance.pitch = 1;
      synth.cancel();
      synth.speak(utterance);
    } catch (err) { /* speech is optional */ }
  }

  function notifyUser(title, body, tag, type, duration, options) {
    sendSystemNotification(title, body, tag);
    toast(body, type || 'reminder', duration || 7000);
    if (!options) return;
    if (options.sound) playReminderBeep();
    if (options.vibrate) vibrateDevice();
    if (options.speakText) speakReminder(options.speakText);
  }

  function updateNotifUI() {
    if (!el.notifStatus) return;
    let key;
    let showButton = false;
    if (!notificationSupported()) {
      key = 'settings.notificationsUnsupported';
    } else if (Notification.permission === 'granted') {
      key = 'settings.notificationsGranted';
    } else if (Notification.permission === 'denied') {
      key = 'settings.notificationsDenied';
    } else {
      key = 'settings.notificationsDefault';
      showButton = true;
    }
    el.notifStatus.textContent = t(key);
    el.enableNotifBtn.hidden = !showButton;
  }

  async function enableNotifications() {
    if (!notificationSupported()) {
      updateNotifUI();
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      updateNotifUI();
      if (permission === 'granted') {
        toast(t('notify.enabledTitle'), 'success');
        sendSystemNotification(t('notify.enabledTitle'), t('notify.enabledBody'), 'taskflow-welcome');
      }
    } catch (err) {
      updateNotifUI();
    }
  }

  function loadReminders() {
    try {
      const raw = localStorage.getItem(REMINDER_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        const fired = parsed.fired && typeof parsed.fired === 'object' ? parsed.fired : {};
        const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
        Object.keys(fired).forEach(function (key) {
          if (!(Number(fired[key]) >= cutoff)) delete fired[key];
        });
        return { fired: fired, summaryDate: typeof parsed.summaryDate === 'string' ? parsed.summaryDate : null };
      }
    } catch (err) { /* ignore corrupt reminder state */ }
    return { fired: {}, summaryDate: null };
  }

  function saveReminders() {
    try { localStorage.setItem(REMINDER_KEY, JSON.stringify(state.reminders)); } catch (err) { /* ignore */ }
  }

  function checkReminders() {
    const now = new Date();
    const today = toDateStr(now);
    if (state.lastRenderedDay && state.lastRenderedDay !== today) renderAll();

    const settings = DB.getSettings();
    const tasks = DB.getTasks();
    let changed = false;
    const windowMs = 60 * 60 * 1000;

    tasks.forEach(function (task) {
      if (task.completed || !task.dueDate || !task.dueTime) return;
      const key = task.id + '|' + task.dueDate + '|' + task.dueTime;
      if (state.reminders.fired[key]) return;
      const due = dateTimeFrom(task.dueDate, task.dueTime);
      const diff = now.getTime() - due.getTime();
      if (diff >= 0 && diff <= windowMs) {
        state.reminders.fired[key] = now.getTime();
        changed = true;
        notifyUser(t('notify.dueNowTitle'), t('notify.dueNowBody', { title: task.title }), 'taskflow-due-' + task.id, 'reminder', 8000, {
          sound: settings.notifySound,
          vibrate: settings.notifyVibrate,
          speakText: settings.notifySpeak ? t('notify.dueNowSpeak', { title: task.title }) : null
        });
      }
    });

    const timeParts = String(settings.dailySummaryTime || '09:00').split(':').map(Number);
    const summaryTarget = new Date(now.getFullYear(), now.getMonth(), now.getDate(), timeParts[0] || 0, timeParts[1] || 0, 0, 0);
    if (now.getTime() >= summaryTarget.getTime() && state.reminders.summaryDate !== today) {
      state.reminders.summaryDate = today;
      changed = true;
      const active = tasks.filter(function (task) { return !task.completed; });
      const todays = active.filter(function (task) { return task.dueDate === today; });
      const overdue = active.filter(function (task) { return task.dueDate && task.dueDate < today; });
      let body;
      if (todays.length > 0) {
        body = t('notify.summaryBody', { count: todays.length });
        if (overdue.length > 0) body += ' ' + t('notify.summaryBodyOverdue', { overdue: overdue.length });
        const titles = todays.slice(0, 4).map(function (task) { return task.title; });
        let titlesText = titles.join(', ');
        if (todays.length > 4) titlesText += ' ' + t('notify.summaryMore', { count: todays.length - 4 });
        body += ' ' + t('notify.summaryTasks', { tasks: titlesText });
      } else if (overdue.length > 0) {
        body = t('notify.summaryOverdueOnly', { overdue: overdue.length });
      } else {
        body = t('notify.summaryEmpty');
      }
      notifyUser(t('notify.summaryTitle'), body, 'taskflow-summary-' + today, 'reminder', 9000);
      if (!document.querySelector('dialog[open]')) openSummaryModal();
    }

    if (changed) saveReminders();
  }

  function startReminderTimer() {
    if (state.reminderTimer) window.clearInterval(state.reminderTimer);
    state.reminderTimer = window.setInterval(checkReminders, 30000);
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(window.location.protocol)) return;
    navigator.serviceWorker.register('./sw.js').then(function (registration) {
      state.swRegistration = registration;
    }).catch(function () { /* offline cache is optional */ });
  }

  /* ---------- Daily summary modal ---------- */

  function renderSummaryModal() {
    if (!el.summaryBody) return;
    const settings = DB.getSettings();
    const today = todayStr();
    const tasks = DB.getTasks();
    const active = tasks.filter(function (task) { return !task.completed; });
    const todays = sortTasks(active.filter(function (task) { return task.dueDate === today; }), 'today', settings);
    const overdue = sortTasks(active.filter(function (task) { return task.dueDate && task.dueDate < today; }), 'overdue', settings);
    const doneToday = tasks.filter(function (task) {
      if (!task.completed || !task.completedAt) return false;
      const date = new Date(task.completedAt);
      return !Number.isNaN(date.getTime()) && toDateStr(date) === today;
    });

    function statHtml(key, value, label) {
      return '<div class="summary-stat summary-stat--' + key + '"><span class="summary-stat__value">' + value + '</span><span class="summary-stat__label">' + escapeHtml(label) + '</span></div>';
    }

    function itemHtml(task, overdueItem) {
      let meta = '';
      if (task.dueTime) meta = formatTime(task.dueTime, settings);
      else if (overdueItem && task.dueDate) meta = formatShortDate(task.dueDate);
      return '<li class="summary-item' + (overdueItem ? ' summary-item--overdue' : '') + '">' +
        '<span class="summary-item__title">' + escapeHtml(task.title) + '</span>' +
        (meta ? '<span class="summary-item__meta">' + escapeHtml(meta) + '</span>' : '') +
      '</li>';
    }

    function sectionHtml(titleKey, list, emptyKey, overdueFlag) {
      const body = list.length
        ? '<ul class="summary-list">' + list.map(function (task) { return itemHtml(task, overdueFlag); }).join('') + '</ul>'
        : '<p class="summary-empty">' + escapeHtml(t(emptyKey)) + '</p>';
      return '<section class="summary-section"><h3 class="summary-section__title">' + escapeHtml(t(titleKey)) + '</h3>' + body + '</section>';
    }

    el.summaryBody.innerHTML =
      '<div class="summary-stats">' +
        statHtml('today', todays.length, t('summary.today')) +
        statHtml('overdue', overdue.length, t('summary.overdue')) +
        statHtml('done', doneToday.length, t('summary.doneToday')) +
      '</div>' +
      sectionHtml('summary.todayList', todays, 'summary.noToday', false) +
      sectionHtml('summary.overdueList', overdue, 'summary.noOverdue', true);
  }

  function openSummaryModal() {
    renderSummaryModal();
    if (!el.summaryDialog.open) el.summaryDialog.showModal();
  }

  /* ---------- Batch add & clipboard add ---------- */

  function openBatchDialog(prefillText) {
    const lists = DB.getLists();
    const settings = DB.getSettings();
    setSelectOptions(el.batchList, lists.map(function (list) {
      return { value: list.id, label: listDisplayName(list) };
    }), getQuickTargetId(lists, settings));
    const quickDue = quickDueDateFor(state.quickDueKey);
    el.batchDueDate.value = quickDue || (state.view.type === 'today' ? todayStr() : '');
    el.batchInput.value = typeof prefillText === 'string' ? prefillText : '';
    clearFieldError(el.batchInput, el.batchError);
    if (!el.batchDialog.open) el.batchDialog.showModal();
    window.setTimeout(function () { el.batchInput.focus(); }, 40);
  }

  async function handleClipboardAdd() {
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      toast(t('quick.clipboardUnsupported'), 'info');
      return;
    }
    let text;
    try {
      text = await navigator.clipboard.readText();
    } catch (err) {
      toast(t('quick.clipboardDenied'), 'info');
      return;
    }
    const trimmed = String(text || '').trim();
    if (!trimmed) {
      toast(t('quick.clipboardEmpty'), 'info');
      return;
    }
    const lines = trimmed.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
    if (lines.length > 1) {
      openBatchDialog(trimmed);
      return;
    }
    el.quickAddInput.value = trimmed.slice(0, 300);
    el.quickAddInput.focus();
    toast(t('quick.clipboardDone'), 'info', 2200);
  }

  function submitBatchForm(event) {
    event.preventDefault();
    const lines = el.batchInput.value.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
    if (!lines.length) {
      showFieldError(el.batchInput, el.batchError, t('batch.empty'));
      return;
    }
    const listId = el.batchList.value;
    const dueDate = el.batchDueDate.value || null;
    const added = [];
    try {
      lines.slice(0, 500).forEach(function (line) {
        added.push(DB.addTask({ title: line.slice(0, 300), listId: listId, dueDate: dueDate }));
      });
      el.batchDialog.close();
      el.batchInput.value = '';
      const lists = DB.getLists();
      const anyVisible = added.some(function (task) { return wouldTaskBeVisible(task, lists); });
      if (!anyVisible) {
        state.view = { type: 'all' };
        state.search = '';
        state.filter = 'all';
        el.searchInput.value = '';
        updateSearchClear();
      }
      renderAll();
      toast(t('batch.added', { count: added.length }), 'success');
      warnStorage();
    } catch (err) {
      toast(t('error.generic'), 'error');
    }
  }

  function handleNotifyOptionChange() {
    DB.updateSettings({
      notifySound: el.settingsNotifySound.checked,
      notifyVibrate: el.settingsNotifyVibrate.checked,
      notifySpeak: el.settingsNotifySpeak.checked
    });
  }

  /* ---------- Settings actions & data ---------- */

  function toggleTheme() {
    const settings = DB.getSettings();
    DB.updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
    renderAll();
  }

  function openSettings() {
    renderSettingsValues(DB.getSettings(), DB.getLists());
    if (!el.settingsDialog.open) el.settingsDialog.showModal();
  }

  function handleLanguageChange() {
    stopVoiceAdd(false);
    stopSpeaking();
    DB.updateSettings({ lang: el.settingsLangSelect.value });
    renderAll();
  }

  function handleSegmentedClick(event) {
    const target = event.target instanceof Element ? event.target.closest('.segmented__btn') : null;
    if (!target) return;
    const group = target.closest('.segmented[data-setting]');
    if (!group) return;
    const key = group.dataset.setting;
    if (['theme', 'weekStart', 'timeFormat'].indexOf(key) === -1) return;
    const patch = {};
    patch[key] = target.dataset.value;
    DB.updateSettings(patch);
    renderAll();
  }

  function handleStartListChange() {
    DB.updateSettings({ startList: el.settingsStartList.value });
    renderAll();
  }

  function handleSortChange() {
    DB.updateSettings({ sortBy: el.settingsSort.value });
    renderAll();
  }

  function handleSummaryTimeChange() {
    const value = el.settingsSummaryTime.value || '09:00';
    DB.updateSettings({ dailySummaryTime: value });
    renderAll();
    window.setTimeout(checkReminders, 250);
  }

  function handleExportJson() {
    downloadFile('taskflow-backup-' + todayStr() + '.json', DB.exportJSON(), 'application/json;charset=utf-8');
    toast(t('settings.exportedJson'), 'success');
  }

  async function handleImportFile(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    if (!file) return;

    let text;
    try {
      text = await file.text();
    } catch (err) {
      input.value = '';
      toast(t('settings.importInvalid'), 'error');
      return;
    }
    input.value = '';

    let parsed;
    try { parsed = JSON.parse(text); } catch (err) { parsed = null; }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tasks) || !Array.isArray(parsed.lists) ||
      (parsed.app !== undefined && parsed.app !== 'TaskFlow')) {
      toast(t('settings.importInvalid'), 'error');
      return;
    }

    const activeImportCount = parsed.tasks.filter(function (task) { return task && !task.completed; }).length;
    const completedImportCount = parsed.tasks.length - activeImportCount;
    const confirmed = await confirmAction({
      title: t('settings.importConfirmTitle'),
      body: t('settings.importConfirmBody', { tasks: parsed.tasks.length, lists: parsed.lists.length }) + ' ' +
        t('settings.importSummaryExtra', { active: activeImportCount, completed: completedImportCount }),
      confirmText: t('common.confirm'),
      danger: true
    });
    if (!confirmed) return;

    try {
      stopVoiceAdd(false);
      stopSpeaking();
      const result = DB.importJSON(text);
      state.view = { type: 'all' };
      state.search = '';
      state.filter = 'all';
      el.searchInput.value = '';
      updateSearchClear();
      state.quickListId = null;
      state.reminders = { fired: {}, summaryDate: null };
      saveReminders();
      renderAll();
      toast(t('settings.importedJson', { tasks: result.tasks, lists: result.lists }), 'success', 4500);
      warnStorage();
    } catch (err) {
      toast(t('settings.importInvalid'), 'error');
    }
  }

  function handleExportIcs() {
    const tasks = DB.getTasks();
    const count = tasks.filter(function (task) { return !task.completed && task.dueDate; }).length;
    if (!count) {
      toast(t('settings.exportIcsEmpty'), 'info');
      return;
    }
    const ics = DB.exportICS({ listName: listDisplayName });
    downloadFile('taskflow-calendar-' + todayStr() + '.ics', ics, 'text/calendar;charset=utf-8');
    toast(t('settings.exportedIcs', { count: count }), 'success');
  }

  async function handleResetData() {
    const confirmed = await confirmAction({
      title: t('settings.resetConfirmTitle'),
      body: t('settings.resetConfirmBody'),
      confirmText: t('common.delete'),
      danger: true
    });
    if (!confirmed) return;
    stopVoiceAdd(false);
    stopSpeaking();
    DB.resetAll();
    state.view = { type: 'all' };
    state.search = '';
    state.filter = 'all';
    el.searchInput.value = '';
    updateSearchClear();
    state.quickListId = null;
    state.quickDueKey = null;
    state.selectMode = false;
    state.selectedIds = {};
    state.reminders = { fired: {}, summaryDate: null };
    saveReminders();
    renderAll();
    toast(t('settings.resetDone'), 'success');
    warnStorage();
  }

  async function handleInstallClick() {
    const promptEvent = state.deferredPrompt;
    if (!promptEvent) return;
    state.deferredPrompt = null;
    el.installBtn.hidden = true;
    try {
      promptEvent.prompt();
      await promptEvent.userChoice;
    } catch (err) { /* the user can still install from the browser menu */ }
  }

  function setupInstallPrompt() {
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      state.deferredPrompt = event;
      if (!window.matchMedia('(display-mode: standalone)').matches) el.installBtn.hidden = false;
    });
    window.addEventListener('appinstalled', function () {
      state.deferredPrompt = null;
      el.installBtn.hidden = true;
      toast(t('nav.installed'), 'success');
    });
  }

  function handleStorageEvent(event) {
    if (event.key === DB.STORAGE_KEY) {
      DB.reload();
      state.reminders = loadReminders();
      renderAll();
    } else if (event.key === REMINDER_KEY) {
      state.reminders = loadReminders();
    }
  }

  /* ---------- Wiring ---------- */

  function cacheEls() {
    const ids = {
      sidebar: 'sidebar', sidebarOverlay: 'sidebarOverlay', menuBtn: 'menuBtn', sidebarCloseBtn: 'sidebarCloseBtn',
      brandHomeBtn: 'brandHomeBtn', viewNav: 'viewNav', listNav: 'listNav', addListBtn: 'addListBtn',
      installBtn: 'installBtn', openSettingsBtn: 'openSettingsBtn', themeBtn: 'themeBtn', themeIconUse: 'themeIconUse',
      speakBtn: 'speakBtn', speakIconUse: 'speakIconUse', viewKicker: 'viewKicker', viewTitle: 'viewTitle',
      viewSubtitle: 'viewSubtitle', searchInput: 'searchInput', searchClearBtn: 'searchClearBtn', taskArea: 'taskArea',
      quickAddForm: 'quickAddForm', quickVoiceBtn: 'quickVoiceBtn', quickVoiceIconUse: 'quickVoiceIconUse',
      quickAddInput: 'quickAddInput', quickListSelect: 'quickListSelect', quickListDot: 'quickListDot', quickHint: 'quickHint',
      toastRegion: 'toastRegion', taskDialog: 'taskDialog', taskForm: 'taskForm', taskDialogTitle: 'taskDialogTitle',
      taskTitle: 'taskTitle', taskTitleError: 'taskTitleError', taskNotes: 'taskNotes', taskList: 'taskList',
      taskDueDate: 'taskDueDate', taskDueTime: 'taskDueTime', taskReminderHint: 'taskReminderHint',
      taskRecurrence: 'taskRecurrence', taskPriority: 'taskPriority', subtaskList: 'subtaskList',
      subtaskCount: 'subtaskCount', subtaskInput: 'subtaskInput', addSubtaskBtn: 'addSubtaskBtn', deleteTaskBtn: 'deleteTaskBtn',
      listDialog: 'listDialog', listForm: 'listForm', listDialogTitle: 'listDialogTitle', listName: 'listName',
      listNameError: 'listNameError', colorSwatches: 'colorSwatches', listDefaultHint: 'listDefaultHint', deleteListBtn: 'deleteListBtn',
      settingsDialog: 'settingsDialog', settingsLangSelect: 'settingsLangSelect', settingsStartList: 'settingsStartList',
      settingsSort: 'settingsSort', settingsSummaryTime: 'settingsSummaryTime', notifStatus: 'notifStatus',
      enableNotifBtn: 'enableNotifBtn', exportJsonBtn: 'exportJsonBtn', importJsonBtn: 'importJsonBtn',
      exportIcsBtn: 'exportIcsBtn', importFileInput: 'importFileInput', resetDataBtn: 'resetDataBtn', appVersion: 'appVersion',
      confirmDialog: 'confirmDialog', confirmTitle: 'confirmTitle', confirmBody: 'confirmBody',
      confirmCancelBtn: 'confirmCancelBtn', confirmOkBtn: 'confirmOkBtn', themeColorMeta: 'themeColorMeta', main: 'main',
      selectModeBtn: 'selectModeBtn', selectModeLabel: 'selectModeLabel', bulkBar: 'bulkBar', bulkCount: 'bulkCount',
      bulkCompleteBtn: 'bulkCompleteBtn', bulkRestoreBtn: 'bulkRestoreBtn', bulkDeleteBtn: 'bulkDeleteBtn', bulkCancelBtn: 'bulkCancelBtn',
      quickDateChips: 'quickDateChips', quickFilters: 'quickFilters', openSummaryBtn: 'openSummaryBtn', quickClipboardBtn: 'quickClipboardBtn',
      quickBatchBtn: 'quickBatchBtn', batchDialog: 'batchDialog', batchForm: 'batchForm', batchInput: 'batchInput',
      batchError: 'batchError', batchList: 'batchList', batchDueDate: 'batchDueDate', summaryDialog: 'summaryDialog',
      summaryBody: 'summaryBody', settingsNotifySound: 'settingsNotifySound', settingsNotifyVibrate: 'settingsNotifyVibrate',
      settingsNotifySpeak: 'settingsNotifySpeak'
    };
    Object.keys(ids).forEach(function (key) { el[key] = document.getElementById(ids[key]); });
    el.taskDialog.setAttribute('aria-modal', 'true');
    el.listDialog.setAttribute('aria-modal', 'true');
    el.settingsDialog.setAttribute('aria-modal', 'true');
    el.batchDialog.setAttribute('aria-modal', 'true');
    el.summaryDialog.setAttribute('aria-modal', 'true');
    el.confirmDialog.setAttribute('aria-modal', 'true');
  }

  function handleBreakpointChange() {
    if (isDesktop()) document.body.classList.remove('sidebar-open');
    syncSidebarUI();
  }

  function bindEvents() {
    el.menuBtn.addEventListener('click', toggleSidebar);
    el.sidebarCloseBtn.addEventListener('click', closeSidebarOnMobile);
    el.sidebarOverlay.addEventListener('click', closeSidebarOnMobile);
    el.brandHomeBtn.addEventListener('click', function () { navigate({ type: 'all' }); });

    el.viewNav.addEventListener('click', function (event) {
      const button = event.target instanceof Element ? event.target.closest('[data-view]') : null;
      if (button) navigate({ type: button.dataset.view });
    });

    el.listNav.addEventListener('click', function (event) {
      if (!(event.target instanceof Element)) return;
      const editButton = event.target.closest('[data-edit-list]');
      if (editButton) {
        openListDialog(editButton.dataset.editList);
        return;
      }
      const link = event.target.closest('[data-list-id]');
      if (link) navigate({ type: 'list', listId: link.dataset.listId });
    });

    el.addListBtn.addEventListener('click', function () { openListDialog(null); });
    el.openSettingsBtn.addEventListener('click', openSettings);
    el.installBtn.addEventListener('click', handleInstallClick);
    el.themeBtn.addEventListener('click', toggleTheme);
    el.speakBtn.addEventListener('click', toggleReadAloud);

    el.searchInput.addEventListener('input', function () {
      state.search = el.searchInput.value;
      updateSearchClear();
      renderMain();
    });
    el.searchClearBtn.addEventListener('click', clearSearch);

    el.openSummaryBtn.addEventListener('click', openSummaryModal);
    el.selectModeBtn.addEventListener('click', function () { toggleSelectMode(); });
    el.bulkCompleteBtn.addEventListener('click', bulkCompleteSelected);
    el.bulkRestoreBtn.addEventListener('click', bulkRestoreSelected);
    el.bulkDeleteBtn.addEventListener('click', bulkDeleteSelected);
    el.bulkCancelBtn.addEventListener('click', function () { toggleSelectMode(false); });
    el.quickDateChips.addEventListener('click', function (event) {
      const chip = event.target instanceof Element ? event.target.closest('[data-quick-date]') : null;
      if (!chip) return;
      const key = chip.dataset.quickDate;
      state.quickDueKey = state.quickDueKey === key ? null : key;
      updateQuickDateChips();
    });
    el.quickFilters.addEventListener('click', function (event) {
      const chip = event.target instanceof Element ? event.target.closest('[data-filter]') : null;
      if (!chip) return;
      setQuickFilter(chip.dataset.filter);
    });

    el.taskArea.addEventListener('click', function (event) {
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const action = target.dataset.action;
      if (action === 'toggle') toggleTask(target.dataset.id);
      else if (action === 'edit') openTaskDialog(target.dataset.id);
      else if (action === 'delete') requestDeleteTask(target.dataset.id);
      else if (action === 'select-toggle') toggleSelected(target.dataset.id);
      else if (action === 'move-overdue') moveOverdueToToday();
      else if (action === 'focus-quick') el.quickAddInput.focus();
      else if (action === 'clear-search') clearSearch();
      else if (action === 'clear-filters') setQuickFilter('all');
    });

    el.quickAddForm.addEventListener('submit', function (event) {
      event.preventDefault();
      submitQuickAdd();
    });
    el.quickVoiceBtn.addEventListener('click', function () {
      if (state.recognition) stopVoiceAdd(true);
      else startVoiceAdd();
    });
    el.quickListSelect.addEventListener('change', function () {
      state.quickListId = el.quickListSelect.value;
      updateQuickMeta();
    });
    el.quickBatchBtn.addEventListener('click', function () { openBatchDialog(''); });
    el.quickClipboardBtn.addEventListener('click', handleClipboardAdd);

    /* Batch add */
    el.batchForm.addEventListener('submit', submitBatchForm);
    el.batchInput.addEventListener('input', function () { clearFieldError(el.batchInput, el.batchError); });
    el.batchDialog.addEventListener('close', function () { clearFieldError(el.batchInput, el.batchError); });
    bindDialogBackdrop(el.batchDialog);
    bindDialogBackdrop(el.summaryDialog);

    /* Task editor */
    el.taskForm.addEventListener('submit', submitTaskForm);
    el.taskTitle.addEventListener('input', function () { clearFieldError(el.taskTitle, el.taskTitleError); });
    el.taskDueDate.addEventListener('change', function () {
      if (!el.taskDueDate.value) {
        el.taskDueTime.value = '';
        el.taskDueTime.disabled = true;
      } else {
        el.taskDueTime.disabled = false;
      }
      updateTaskReminderHint();
    });
    el.taskDueTime.addEventListener('input', updateTaskReminderHint);
    el.taskDueTime.addEventListener('change', updateTaskReminderHint);
    el.addSubtaskBtn.addEventListener('click', addSubtaskFromInput);
    el.subtaskInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        addSubtaskFromInput();
      }
    });
    el.subtaskList.addEventListener('click', function (event) {
      const button = event.target instanceof Element ? event.target.closest('[data-subtask-remove]') : null;
      if (!button) return;
      const index = Number(button.dataset.subtaskRemove);
      if (Number.isInteger(index) && state.subtasksDraft[index]) {
        state.subtasksDraft.splice(index, 1);
        renderSubtasksDraft();
        el.subtaskInput.focus();
      }
    });
    el.subtaskList.addEventListener('change', function (event) {
      const checkbox = event.target instanceof Element ? event.target.closest('[data-subtask-toggle]') : null;
      if (!checkbox) return;
      const index = Number(checkbox.dataset.subtaskToggle);
      const item = state.subtasksDraft[index];
      if (!item) return;
      item.done = checkbox.checked;
      const row = checkbox.closest('.subtask-row');
      if (row) row.classList.toggle('is-done', checkbox.checked);
      updateSubtaskCount();
    });
    el.deleteTaskBtn.addEventListener('click', function () {
      if (state.editingTaskId) requestDeleteTask(state.editingTaskId);
    });
    el.taskDialog.addEventListener('close', function () {
      state.editingTaskId = null;
      state.subtasksDraft = [];
      clearFieldError(el.taskTitle, el.taskTitleError);
    });
    bindDialogBackdrop(el.taskDialog);

    /* List editor */
    el.listForm.addEventListener('submit', submitListForm);
    el.listName.addEventListener('input', function () { clearFieldError(el.listName, el.listNameError); });
    el.colorSwatches.addEventListener('click', function (event) {
      const button = event.target instanceof Element ? event.target.closest('.swatch') : null;
      if (!button) return;
      state.listColor = button.dataset.color;
      $$('.swatch', el.colorSwatches).forEach(function (swatch) {
        swatch.setAttribute('aria-pressed', swatch.dataset.color === state.listColor ? 'true' : 'false');
      });
    });
    el.deleteListBtn.addEventListener('click', requestDeleteList);
    el.listDialog.addEventListener('close', function () {
      state.editingListId = null;
      clearFieldError(el.listName, el.listNameError);
    });
    bindDialogBackdrop(el.listDialog);

    /* Settings */
    el.settingsDialog.addEventListener('click', handleSegmentedClick);
    el.settingsLangSelect.addEventListener('change', handleLanguageChange);
    el.settingsStartList.addEventListener('change', handleStartListChange);
    el.settingsSort.addEventListener('change', handleSortChange);
    el.settingsSummaryTime.addEventListener('change', handleSummaryTimeChange);
    el.settingsNotifySound.addEventListener('change', handleNotifyOptionChange);
    el.settingsNotifyVibrate.addEventListener('change', handleNotifyOptionChange);
    el.settingsNotifySpeak.addEventListener('change', handleNotifyOptionChange);
    el.enableNotifBtn.addEventListener('click', enableNotifications);
    el.exportJsonBtn.addEventListener('click', handleExportJson);
    el.importJsonBtn.addEventListener('click', function () {
      el.importFileInput.value = '';
      el.importFileInput.click();
    });
    el.importFileInput.addEventListener('change', handleImportFile);
    el.exportIcsBtn.addEventListener('click', handleExportIcs);
    el.resetDataBtn.addEventListener('click', handleResetData);
    bindDialogBackdrop(el.settingsDialog);

    /* Confirm dialog */
    el.confirmOkBtn.addEventListener('click', function () { resolveConfirm(true); });
    el.confirmCancelBtn.addEventListener('click', function () { resolveConfirm(false); });
    el.confirmDialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      resolveConfirm(false);
    });
    el.confirmDialog.addEventListener('click', function (event) {
      if (event.target === el.confirmDialog) resolveConfirm(false);
    });
    el.confirmDialog.addEventListener('close', function () {
      if (state.confirmResolver) {
        const resolver = state.confirmResolver;
        state.confirmResolver = null;
        resolver(false);
      }
    });

    document.addEventListener('click', function (event) {
      const button = event.target instanceof Element ? event.target.closest('[data-close-dialog]') : null;
      if (!button) return;
      const dialog = button.closest('dialog');
      if (dialog) dialog.close();
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]')) return;
      if (!isDesktop() && document.body.classList.contains('sidebar-open')) closeSidebarOnMobile();
    });

    if (typeof desktopMq.addEventListener === 'function') desktopMq.addEventListener('change', handleBreakpointChange);
    else if (typeof desktopMq.addListener === 'function') desktopMq.addListener(handleBreakpointChange);

    window.addEventListener('storage', handleStorageEvent);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') checkReminders();
    });
    window.addEventListener('pagehide', function () {
      if (state.recognition) stopVoiceAdd(false);
      stopSpeaking();
    });
  }

  function init() {
    cacheEls();
    state.reminders = loadReminders();
    if (isDesktop() && readSidebarPref()) document.body.classList.add('sidebar-collapsed');
    bindEvents();
    setupInstallPrompt();
    registerServiceWorker();
    renderAll();
    if (!DB.isStorageAvailable()) {
      state.storageWarned = true;
      toast(t('error.storage'), 'error', 6500);
    }
    startReminderTimer();
    window.setTimeout(checkReminders, 900);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
