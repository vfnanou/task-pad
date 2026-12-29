'use strict';

/*
 * task-pad functions.
 *
 * The whole to-do list lives in the plugin's user storage under STORE_KEY as a
 * plain JSON array of tasks:
 *   { id, title, due: 'YYYY-MM-DD' | null, prio: 0 | 1, done, createdAt, doneAt, source? }
 *
 * Every write (page buttons, the message-menu popover, the agent tools) goes
 * through this file so three things stay in step:
 *   - storage (the list itself),
 *   - the Inbox notice of each task that is due today or overdue (key task:<id>;
 *     what was posted is remembered under NOTICE_KEY so nothing is re-put needlessly),
 *   - the right-bar status line of the 'todo' page.
 *
 * "Today" is the caller's: pages pass their local day as `today` (see pickToday).
 * Nothing runs on a clock, so the page calls todoSync when it opens and when
 * the day changes; that is what turns "due tomorrow" into "due today".
 */

const STORE_KEY = 'task-pad:tasks';
const APP_ID = 'todo';
const MAX_TASKS = 2000;
const MAX_TITLE = 300;

function str(v) { return v === null || v === undefined ? '' : String(v); }

function pad2(n) { return (n < 10 ? '0' : '') + n; }
function fmtDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function todayStr() { return fmtDate(new Date()); }

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(s));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
  const d = new Date(y, mo - 1, da);
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return null;
  return d;
}
function isValidDate(s) { return !!parseDate(s); }

function addDays(dateStr, n) {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
}

// Whole days from a to b (b - a); null when either side is not a date.
function dayDiff(a, b) {
  const da = parseDate(a), db = parseDate(b);
  if (!da || !db) return null;
  return Math.round((Date.UTC(db.getFullYear(), db.getMonth(), db.getDate()) -
    Date.UTC(da.getFullYear(), da.getMonth(), da.getDate())) / 86400000);
}

function newId() {
  return 't' + Date.now().toString(36) + Math.floor(Math.random() * 46656).toString(36);
}

function cut(s, n) {
  const a = Array.from(String(s));
  return a.length <= n ? String(s) : a.slice(0, Math.max(0, n - 1)).join('') + '…';
}

function normTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = str(raw.title).replace(/[\r\n\t ]+/g, ' ').trim();
  if (!title) return null;
  const t = {
    id: (typeof raw.id === 'string' && /^[A-Za-z0-9_-]{2,40}$/.test(raw.id)) ? raw.id : newId(),
    title: title.slice(0, MAX_TITLE),
    due: isValidDate(raw.due) ? raw.due : null,
    prio: raw.prio === 1 || raw.prio === '1' || raw.prio === 'high' ? 1 : 0,
    done: !!raw.done,
    createdAt: Number(raw.createdAt) || Date.now(),
    doneAt: raw.done ? (Number(raw.doneAt) || Date.now()) : null,
    source: null
  };
  if (raw.source && typeof raw.source === 'object') {
    const s = {
      room: str(raw.source.room).slice(0, 80),
      by: str(raw.source.by).slice(0, 80),
      seq: Number(raw.source.seq) || 0
    };
    if (s.room || s.by) t.source = s;
  }
  return t;
}

function dueState(t, today) {
  if (t.done) return 'done';
  if (!t.due) return 'none';
  const d = dayDiff(today, t.due);
  if (d === null) return 'none';
  if (d < 0) return 'overdue';
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  return 'future';
}

function counts(tasks, today) {
  const c = { open: 0, overdue: 0, today: 0, high: 0, done: 0 };
  for (const t of tasks) {
    if (t.done) { c.done++; continue; }
    c.open++;
    if (t.prio === 1) c.high++;
    const st = dueState(t, today);
    if (st === 'overdue') c.overdue++;
    else if (st === 'today') c.today++;
  }
  return c;
}

function publicTask(t, today) {
  return {
    id: t.id,
    title: t.title,
    due: t.due || null,
    priority: t.prio === 1 ? 'high' : 'normal',
    done: !!t.done,
    state: dueState(t, today),
    source: t.source || null
  };
}

// The Inbox notice for a task that is due today or overdue; null otherwise.
function noticeFor(t, today) {
  const st = dueState(t, today);
  if (st !== 'overdue' && st !== 'today') return null;
  let head;
  if (st === 'overdue') head = '已逾期 ' + (-dayDiff(today, t.due)) + ' 天：';
  else head = '今天到期：';
  const title = cut(head + t.title, 60);
  const parts = ['截止 ' + t.due];
  if (t.prio === 1) parts.push('重要');
  if (t.source && t.source.by) parts.push('来自 ' + t.source.by);
  return {
    key: 'task:' + t.id,
    type: 'todo',
    label: '待办',
    title: title,
    summary: cut(parts.join(' · '), 200),
    page: APP_ID,
    command: 'focus:' + t.id
  };
}

function statusLine(c) {
  if (!c.open) return { short: '', line: '' };
  let line = '待办：' + c.open + ' 件未完成';
  if (c.overdue) line += '，' + c.overdue + ' 件逾期';
  if (c.today) line += '，' + c.today + ' 件今天到期';
  return { short: (c.open > 99 ? '99+' : c.open) + '待办', line: cut(line, 80) };
}

function cmpOpen(a, b, today) {
  const rank = function (t) {
    const s = dueState(t, today);
    return s === 'overdue' ? 0 : s === 'today' ? 1 : s === 'tomorrow' ? 2 : s === 'future' ? 3 : 4;
  };
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (a.due && b.due && a.due !== b.due) return a.due < b.due ? -1 : 1;
  if (a.prio !== b.prio) return b.prio - a.prio;
  return (a.createdAt || 0) - (b.createdAt || 0);
}

async function loadTasks(ctx) {
  const raw = await ctx.space.storage.get(STORE_KEY, { scope: 'user' });
  const out = [];
  if (Array.isArray(raw)) {
    for (const r of raw) {
      const t = normTask(r);
      if (t) out.push(t);
    }
  }
  return out;
}

async function saveTasks(ctx, tasks) {
  await ctx.space.storage.set(STORE_KEY, tasks, { scope: 'user' });
}

async function pushStatus(ctx, tasks, today) {
  try {
    const line = statusLine(counts(tasks, today || todayStr()));
    await ctx.space.status.set(APP_ID, line.short, line.line);
  } catch (e) { /* rate limited or not available right now */ }
}

/*
 * Inbox notices.
 *
 * What was last posted for each task is kept in user storage (NOTICE_KEY) as
 *   { posted: { <taskId>: '<title>|<summary>' }, log: [<ms of each new notice>] }
 * so a sync only puts a notice whose text changed (a task that became due
 * today, an overdue count that went up a day) and only takes away notices that
 * were posted. Mira allows 20 new notices an hour; a new key past that budget
 * waits for the next sync (reported as `deferred`).
 */
const NOTICE_KEY = 'task-pad:notices';
const NOTICE_BUDGET = 20;
const HOUR = 3600000;

async function loadNoticeState(ctx) {
  let raw = null;
  try { raw = await ctx.space.storage.get(NOTICE_KEY, { scope: 'user' }); } catch (e) { raw = null; }
  const st = { posted: {}, log: [] };
  if (raw && typeof raw === 'object') {
    if (raw.posted && typeof raw.posted === 'object') {
      for (const k of Object.keys(raw.posted)) {
        if (typeof raw.posted[k] === 'string') st.posted[k] = raw.posted[k];
      }
    }
    if (Array.isArray(raw.log)) {
      const since = Date.now() - HOUR;
      st.log = raw.log.map(Number).filter(function (x) { return x > since; }).slice(-100);
    }
  }
  return st;
}

function noticeSig(n) { return n.title + '|' + n.summary; }

// Bring the Inbox in line with the list. `today` is the page's (or the
// function's) local day. Returns { put, cleared, deferred }.
async function reconcileNotices(ctx, tasks, today) {
  const st = await loadNoticeState(ctx);
  const before = JSON.stringify(st);
  const res = { put: 0, cleared: 0, deferred: 0 };
  const open = tasks.filter(function (t) { return !t.done; })
    .sort(function (a, b) {
      // the most pressing first, so a tight budget goes to them
      if (a.prio !== b.prio) return b.prio - a.prio;
      return cmpOpen(a, b, today);
    });
  const want = {};
  for (const t of open) {
    const n = noticeFor(t, today);
    if (n) want[t.id] = n;
  }
  // take away notices of tasks that are done, gone or no longer due
  for (const id of Object.keys(st.posted)) {
    if (want[id]) continue;
    try {
      await ctx.space.inbox.done('task:' + id);
      delete st.posted[id];
      res.cleared++;
    } catch (e) { /* try again next time */ }
  }
  for (const t of open) {
    const n = want[t.id];
    if (!n) continue;
    const sig = noticeSig(n);
    if (st.posted[t.id] === sig) continue;
    const isNew = !(t.id in st.posted);
    if (isNew && st.log.length >= NOTICE_BUDGET) { res.deferred++; continue; }
    try {
      await ctx.space.inbox.put(n);
      st.posted[t.id] = sig;
      if (isNew) st.log.push(Date.now());
      res.put++;
    } catch (e) {
      // not granted, or rate limited: leave it for the next sync
      res.deferred++;
    }
  }
  if (JSON.stringify(st) !== before) {
    try { await ctx.space.storage.set(NOTICE_KEY, st, { scope: 'user' }); } catch (e) {}
  }
  return res;
}

// Status line + notices after a change.
async function afterWrite(ctx, tasks, today) {
  let notices = null;
  try { notices = await reconcileNotices(ctx, tasks, today); } catch (e) { notices = null; }
  await pushStatus(ctx, tasks, today);
  return notices;
}

// The day the caller lives in. A page passes its own local day so page and
// function agree; it must be a real date within a day of this sandbox's clock
// (time zones differ by at most ~26 hours), otherwise the sandbox's day is used.
function pickToday(a) {
  const own = todayStr();
  const t = a && typeof a === 'object' ? str(a.today).trim() : '';
  if (t && isValidDate(t)) {
    const d = dayDiff(own, t);
    if (d !== null && Math.abs(d) <= 1) return t;
  }
  return own;
}

function cleanTitle(v) {
  return str(v).replace(/[\r\n\t ]+/g, ' ').trim();
}

function resolveDue(raw, today) {
  const s = str(raw).trim().toLowerCase();
  if (!s) return null;
  if (s === 'today') return today;
  if (s === 'tomorrow') return addDays(today, 1);
  if (s === 'next-week' || s === 'next week') return addDays(today, 7);
  if (isValidDate(s)) return s;
  throw new Error('due must be YYYY-MM-DD, today, tomorrow or next-week');
}

function resolvePriority(v) {
  return (v === 'high' || v === 1 || v === '1' || v === true) ? 1 : 0;
}

function matchesDue(t, filter, today) {
  if (filter === 'today') return t.due === today;
  if (filter === 'tomorrow') return t.due === addDays(today, 1);
  if (filter === 'overdue') return !t.done && !!t.due && t.due < today;
  if (filter === 'week') return !!t.due && t.due >= today && t.due <= addDays(today, 7);
  if (filter === 'none') return !t.due;
  if (isValidDate(filter)) return t.due === filter;
  throw new Error('due filter must be today, tomorrow, overdue, week, none or a YYYY-MM-DD date');
}

// One task by id, or by part of its title among open tasks.
// Returns { task } or { result } (a ready answer: ambiguous / already done).
function findTask(tasks, a, today) {
  const id = str(a.id).trim();
  if (id) {
    const t = tasks.find(function (x) { return x.id === id; });
    if (!t) throw new Error('no task with id ' + id);
    return { task: t };
  }
  const m = str(a.match === undefined ? a.title : a.match).replace(/\s+/g, ' ').trim().toLowerCase();
  if (!m) throw new Error('give id, or match (part of the title)');
  const open = tasks.filter(function (x) { return !x.done; });
  const exact = open.filter(function (x) { return x.title.toLowerCase() === m; });
  const part = open.filter(function (x) { return x.title.toLowerCase().indexOf(m) >= 0; });
  const hits = exact.length ? exact : part;
  if (!hits.length) {
    const wasDone = tasks.filter(function (x) { return x.done && x.title.toLowerCase().indexOf(m) >= 0; });
    if (wasDone.length) {
      return { result: { ok: true, alreadyDone: true, message: 'already marked done',
        tasks: wasDone.map(function (t) { return publicTask(t, today); }) } };
    }
    throw new Error('no open task matching "' + m + '"');
  }
  if (hits.length > 1) {
    return { result: { ok: false, needMore: true,
      message: 'several open tasks match; call again with an id or a longer match',
      candidates: hits.map(function (t) { return publicTask(t, today); }) } };
  }
  return { task: hits[0] };
}

function makeSource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = {
    room: str(raw.room).slice(0, 80),
    by: str(raw.by).slice(0, 80),
    seq: Number(raw.seq) || 0
  };
  return (s.room || s.by) ? s : null;
}

// Apply title / due / priority / done from `a` to task `t` (shared by the page
// and the todo_update tool). Throws on bad input before changing anything.
function applyEdit(t, a, today) {
  let title, due, prio, done;
  if (a.title !== undefined && a.title !== null) {
    title = cleanTitle(a.title);
    if (!title) throw new Error('title cannot be empty');
  }
  if (a.due !== undefined) {
    const s = str(a.due).trim().toLowerCase();
    due = (s === '' || s === 'none' || s === 'null') ? null : resolveDue(s, today);
  }
  const p = a.priority !== undefined ? a.priority : a.prio;
  if (p !== undefined) prio = resolvePriority(p);
  if (a.done !== undefined) done = a.done === true || a.done === 'true' || a.done === 1;
  if (title !== undefined) t.title = title.slice(0, MAX_TITLE);
  if (due !== undefined) t.due = due;
  if (prio !== undefined) t.prio = prio;
  if (done !== undefined) {
    if (done && !t.done) t.doneAt = Date.now();
    if (!done) t.doneAt = null;
    t.done = done;
  }
}

/* ------------------------------ agent tools ------------------------------ */

export async function todoList(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const tasks = await loadTasks(ctx);
  const status = a.status === 'done' || a.status === 'all' ? a.status : 'open';
  let list = tasks.slice();
  if (status === 'open') list = list.filter(function (t) { return !t.done; });
  else if (status === 'done') list = list.filter(function (t) { return t.done; });
  const dueF = str(a.due).trim().toLowerCase();
  if (dueF) list = list.filter(function (t) { return matchesDue(t, dueF, today); });
  if (status === 'done') {
    list.sort(function (x, y) { return (y.doneAt || 0) - (x.doneAt || 0); });
  } else if (status === 'all') {
    const open = list.filter(function (t) { return !t.done; }).sort(function (x, y) { return cmpOpen(x, y, today); });
    const done = list.filter(function (t) { return t.done; }).sort(function (x, y) { return (y.doneAt || 0) - (x.doneAt || 0); });
    list = open.concat(done);
  } else {
    list.sort(function (x, y) { return cmpOpen(x, y, today); });
  }
  return {
    ok: true,
    today: today,
    counts: counts(tasks, today),
    tasks: list.map(function (t) { return publicTask(t, today); })
  };
}

export async function todoAdd(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const title = cleanTitle(a.title === undefined ? a.text : a.title);
  if (!title) throw new Error('title is required');
  const today = pickToday(a);
  const due = resolveDue(a.due, today);
  const prio = resolvePriority(a.priority === undefined ? a.prio : a.priority);
  const tasks = await loadTasks(ctx);
  if (tasks.length >= MAX_TASKS) throw new Error('the to-do list is full (' + MAX_TASKS + ' tasks)');
  const t = {
    id: newId(),
    title: title.slice(0, MAX_TITLE),
    due: due,
    prio: prio,
    done: false,
    createdAt: Date.now(),
    doneAt: null,
    source: makeSource(a.source)
  };
  tasks.push(t);
  await saveTasks(ctx, tasks);
  await afterWrite(ctx, tasks, today);
  return { ok: true, task: publicTask(t, today), counts: counts(tasks, today) };
}

export async function todoDone(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const tasks = await loadTasks(ctx);
  const found = findTask(tasks, a, today);
  if (found.result) return found.result;
  const t = found.task;
  if (!t.done) {
    t.done = true;
    t.doneAt = Date.now();
    await saveTasks(ctx, tasks);
    await afterWrite(ctx, tasks, today);
  }
  return { ok: true, done: [publicTask(t, today)], counts: counts(tasks, today) };
}

// todo_update tool and the page's edits: id (or match for the tool), then any of
// title / due (YYYY-MM-DD, today, tomorrow, next-week, or none/null/'' to clear) /
// priority / done.
export async function todoUpdate(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const tasks = await loadTasks(ctx);
  const found = findTask(tasks, a, today);
  if (found.result) return found.result;
  const t = found.task;
  applyEdit(t, a, today);
  await saveTasks(ctx, tasks);
  await afterWrite(ctx, tasks, today);
  return { ok: true, task: publicTask(t, today), counts: counts(tasks, today) };
}

/* -------------------- used by the plugin's own pages -------------------- */

// Re-evaluate the status line and every task's Inbox notice for `today`.
// The page calls it when it opens and when the day changes.
export async function todoSync(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const tasks = await loadTasks(ctx);
  const notices = await afterWrite(ctx, tasks, today);
  return { ok: true, today: today, counts: counts(tasks, today), notices: notices };
}

// Kept for pages of 0.1.0 that may still be open.
export async function todoStatus(args, ctx) {
  return todoSync(args, ctx);
}

export async function todoRemove(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const id = str(a.id);
  const today = pickToday(a);
  const tasks = await loadTasks(ctx);
  const idx = tasks.findIndex(function (x) { return x.id === id; });
  if (idx < 0) throw new Error('no task with that id');
  const removed = tasks.splice(idx, 1)[0];
  await saveTasks(ctx, tasks);
  await afterWrite(ctx, tasks, today);
  return { ok: true, removed: removed, index: idx, counts: counts(tasks, today) };
}

// Remove every finished task. Returns them with their places for an undo.
export async function todoClearDone(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const tasks = await loadTasks(ctx);
  const removed = [];
  const keep = [];
  tasks.forEach(function (t, i) {
    if (t.done) removed.push({ task: t, index: i });
    else keep.push(t);
  });
  if (removed.length) {
    await saveTasks(ctx, keep);
    await afterWrite(ctx, keep, today);
  }
  return { ok: true, removed: removed, count: removed.length, counts: counts(keep, today) };
}

// Put back one task ({ task, index }) or several ({ items: [{ task, index }] },
// indexes as they were before the removal, restored lowest first).
export async function todoRestore(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const items = Array.isArray(a.items) ? a.items.slice(0, MAX_TASKS) : [{ task: a.task, index: a.index }];
  const tasks = await loadTasks(ctx);
  const fixed = [];
  for (const it of items) {
    const t = it && normTask(it.task);
    if (t) fixed.push({ task: t, index: Math.max(0, Number(it.index) || 0) });
  }
  if (!fixed.length) throw new Error('task is required');
  if (tasks.length + fixed.length > MAX_TASKS) throw new Error('the to-do list is full (' + MAX_TASKS + ' tasks)');
  fixed.sort(function (x, y) { return x.index - y.index; });
  const out = [];
  for (const it of fixed) {
    const t = it.task;
    if (tasks.some(function (x) { return x.id === t.id; })) t.id = newId();
    tasks.splice(Math.min(it.index, tasks.length), 0, t);
    out.push(t);
  }
  await saveTasks(ctx, tasks);
  await afterWrite(ctx, tasks, today);
  return {
    ok: true,
    task: publicTask(out[0], today),
    tasks: out.map(function (t) { return publicTask(t, today); }),
    counts: counts(tasks, today)
  };
}
