'use strict';

/*
 * task-pad functions.
 *
 * PERSONAL LIST — the plugin's user storage, STORE_KEY, a plain JSON array:
 *   { id, title, due: 'YYYY-MM-DD' | null, prio: 0 | 1, done, createdAt, doneAt,
 *     source?: { room, by, seq },
 *     repeat?: { k: 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'interval', d?: [1..7], n?: number },
 *     subs?: [{ id, title, done }],
 *     next?: '<id of the occurrence this one spawned when it was completed>' }
 *
 * TEAM LISTS — one per channel, in the plugin's SPACE storage (everyone in the
 * space reads the same value; observers may not write it), key TEAM_PREFIX + room:
 *   { v: 1, room: { id, name }, items: [{ id, title, due, done, doneAt, doneBy,
 *     assignee: { id, name } | null, by: { id, name }, createdAt, source? }],
 *     people: { <id>: <name> }, updatedAt }
 *
 * Every write (page buttons, the message-menu popover, the channel-head popover
 * and the agent tools) goes through this file so these stay in step:
 *   - storage (the lists themselves),
 *   - the Inbox notice of each personal task that is due today or overdue
 *     (key task:<id>; what was posted is remembered under NOTICE_KEY),
 *   - the right-bar status line of the 'todo' page and the channel-head line.
 *
 * "Today" is the caller's: pages pass their local day as `today` (see pickToday).
 * Nothing runs on a clock, so the page calls todoSync when it opens and when
 * the day changes; that is what turns "due tomorrow" into "due today".
 */

const STORE_KEY = 'task-pad:tasks';
const APP_ID = 'todo';
const TEAM_SLOT = 'team';
const TEAM_PREFIX = 'task-pad:team:';
const MAX_TASKS = 2000;
const MAX_TITLE = 300;
const MAX_SUBS = 50;
const MAX_SUB_TITLE = 200;
const MAX_TEAM_ITEMS = 300;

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

function newId(p) {
  return (p || 't') + Date.now().toString(36) + Math.floor(Math.random() * 1679616).toString(36);
}

function cut(s, n) {
  const a = Array.from(String(s));
  return a.length <= n ? String(s) : a.slice(0, Math.max(0, n - 1)).join('') + '…';
}

function cleanTitle(v) {
  return str(v).replace(/[\r\n\t ]+/g, ' ').trim();
}

/* ------------------------------- repeating ------------------------------- */

// ISO weekday 1 (Mon) … 7 (Sun)
function isoDay(dateStr) { const d = parseDate(dateStr); return ((d.getDay() + 6) % 7) + 1; }
function daysInMonth(y, m0) { return new Date(y, m0 + 1, 0).getDate(); }

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_ZH = ['一', '二', '三', '四', '五', '六', '日'];
const DAY_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function dayToken(tok) {
  const s = str(tok).trim().toLowerCase().replace(/^(周|星期|礼拜)/, '');
  if (!s) return 0;
  if (/^[1-7]$/.test(s)) return Number(s);
  const i3 = DAY_KEYS.indexOf(s.slice(0, 3));
  if (i3 >= 0 && /^[a-z]+$/.test(s)) return i3 + 1;
  const iz = DAY_ZH.indexOf(s);
  if (iz >= 0) return iz + 1;
  if (s === '天') return 7;
  return 0;
}

function normDays(list) {
  const out = [];
  for (const x of list) {
    const n = typeof x === 'number' ? x : dayToken(x);
    if (n >= 1 && n <= 7 && out.indexOf(n) < 0) out.push(n);
  }
  return out.sort(function (a, b) { return a - b; });
}

// Stored shape (already clean) → a valid repeat or null. Never throws.
function cleanRepeat(r) {
  if (!r || typeof r !== 'object') return null;
  const k = r.k;
  if (k === 'daily' || k === 'weekdays') return { k: k };
  if (k === 'weekly') {
    const d = Array.isArray(r.d) ? normDays(r.d) : [];
    return d.length ? { k: 'weekly', d: d } : null;
  }
  if (k === 'monthly') {
    const n = Math.floor(Number(r.n));
    return n >= 1 && n <= 31 ? { k: 'monthly', n: n } : null;
  }
  if (k === 'interval') {
    const n = Math.floor(Number(r.n));
    if (n === 1) return { k: 'daily' };
    return n >= 2 && n <= 365 ? { k: 'interval', n: n } : null;
  }
  return null;
}

/*
 * What a caller (page, agent) gives → a repeat, null to clear it, or an Error.
 * Strings: none | daily | weekdays | weekly | weekly:mon,thu | monthly |
 * monthly:15 | every:3 (every N days); a few spoken forms too. `due` fills a
 * plain "weekly" (that weekday) or "monthly" (that day of the month).
 */
function parseRepeat(raw, due) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === false) return null;
  if (typeof raw === 'object') {
    const k = str(raw.kind || raw.k).toLowerCase();
    if (!k || k === 'none') return null;
    if (k === 'daily' || k === 'weekdays') return { k: k };
    if (k === 'weekly') {
      const days = normDays(Array.isArray(raw.days || raw.d) ? (raw.days || raw.d) : []);
      if (days.length) return { k: 'weekly', d: days };
      if (due) return { k: 'weekly', d: [isoDay(due)] };
      throw new Error('repeat weekly needs days (e.g. weekly:mon,thu) or a due date');
    }
    if (k === 'monthly') {
      const n = Math.floor(Number(raw.day !== undefined ? raw.day : raw.n));
      if (n >= 1 && n <= 31) return { k: 'monthly', n: n };
      if (due) return { k: 'monthly', n: Number(due.slice(8, 10)) };
      throw new Error('repeat monthly needs a day 1-31 (e.g. monthly:15) or a due date');
    }
    if (k === 'interval' || k === 'every') {
      const n = Math.floor(Number(raw.every !== undefined ? raw.every : raw.n));
      const r = cleanRepeat({ k: 'interval', n: n });
      if (r) return r;
      throw new Error('repeat every N days needs N between 1 and 365');
    }
    throw new Error('unknown repeat kind: ' + k);
  }
  const s = str(raw).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s || s === 'none' || s === 'null' || s === 'off' || s === 'no' || s === 'never' || s === '不重复') return null;
  if (s === 'daily' || s === 'every day' || s === 'everyday' || s === '每天' || s === '每日') return { k: 'daily' };
  if (s === 'weekdays' || s === 'workdays' || s === 'every weekday' || s === '工作日' || s === '每个工作日') return { k: 'weekdays' };
  let m = /^(?:weekly|every week|每周)(?:\s*(?:[:：]|on)?\s*(.+))?$/.exec(s);
  if (m) {
    if (m[1]) {
      const toks = m[1].split(/[\s,，、/+&]+|and/).filter(Boolean);
      let days = [];
      for (const t of toks) {
        // 每周一三五 → 一 三 五
        if (/^[一二三四五六日天]{2,}$/.test(t)) days = days.concat(Array.from(t));
        else days.push(t);
      }
      const d = normDays(days);
      if (!d.length || d.length < days.filter(Boolean).length) throw new Error('could not read the weekdays in "' + raw + '"; use weekly:mon,thu');
      return { k: 'weekly', d: d };
    }
    return parseRepeat({ kind: 'weekly' }, due);
  }
  m = /^(?:monthly|every month|每月)(?:\s*(?:[:：]|on(?: day)?)?\s*(\d{1,2})\s*(?:日|号|st|nd|rd|th)?)?$/.exec(s);
  if (m) return parseRepeat({ kind: 'monthly', day: m[1] === undefined ? undefined : Number(m[1]) }, due);
  m = /^(?:every|interval|每隔?)\s*[:：]?\s*(\d{1,3})\s*(?:days?|d|天)?$/.exec(s);
  if (m) return parseRepeat({ kind: 'interval', every: Number(m[1]) }, due);
  throw new Error('repeat must be none, daily, weekdays, weekly, weekly:mon,thu, monthly, monthly:15 or every:N');
}

function repeatCode(r) {
  if (!r) return null;
  if (r.k === 'weekly') return 'weekly:' + r.d.map(function (n) { return DAY_KEYS[n - 1]; }).join(',');
  if (r.k === 'monthly') return 'monthly:' + r.n;
  if (r.k === 'interval') return 'every:' + r.n;
  return r.k;
}

function repeatLabel(r, zh) {
  if (!r) return '';
  if (r.k === 'daily') return zh ? '每天' : 'daily';
  if (r.k === 'weekdays') return zh ? '工作日' : 'weekdays';
  if (r.k === 'weekly') {
    if (r.d.length === 7) return zh ? '每天' : 'daily';
    return zh ? '每周' + r.d.map(function (n) { return DAY_ZH[n - 1]; }).join('、')
      : 'weekly ' + r.d.map(function (n) { return DAY_EN[n - 1]; }).join(', ');
  }
  if (r.k === 'monthly') return zh ? '每月 ' + r.n + ' 日' : 'monthly on day ' + r.n;
  if (r.k === 'interval') return zh ? '每 ' + r.n + ' 天' : 'every ' + r.n + ' days';
  return '';
}

function matchesRepeat(r, dateStr) {
  if (r.k === 'daily') return true;
  if (r.k === 'weekdays') return isoDay(dateStr) <= 5;
  if (r.k === 'weekly') return r.d.indexOf(isoDay(dateStr)) >= 0;
  if (r.k === 'monthly') {
    const d = parseDate(dateStr);
    return d.getDate() === Math.min(r.n, daysInMonth(d.getFullYear(), d.getMonth()));
  }
  return false;
}

// The first occurrence strictly after `after`. `anchor` (the series' current
// due date) keeps an every-N-days rhythm; a monthly day past the month's end
// falls on its last day.
function nextAfter(r, anchor, after) {
  if (r.k === 'interval') {
    const gap = dayDiff(anchor, after);
    const steps = gap < 0 ? 1 : Math.floor(gap / r.n) + 1;
    return addDays(anchor, steps * r.n);
  }
  if (r.k === 'monthly') {
    const d = parseDate(after);
    let y = d.getFullYear(), m = d.getMonth();
    const inThis = Math.min(r.n, daysInMonth(y, m));
    if (inThis > d.getDate()) return fmtDate(new Date(y, m, inThis));
    m++; if (m > 11) { m = 0; y++; }
    return fmtDate(new Date(y, m, Math.min(r.n, daysInMonth(y, m))));
  }
  let c = addDays(after, 1);
  for (let i = 0; i < 8 && !matchesRepeat(r, c); i++) c = addDays(c, 1);
  return c;
}

// First occurrence on or after `from` (for a new series with no due date).
function firstOnOrAfter(r, from) {
  if (r.k === 'interval') return from;
  return matchesRepeat(r, from) ? from : nextAfter(r, from, from);
}

// Where a completed occurrence's successor falls: the next one after both
// its due day and today, so finishing late does not leave a string of
// overdue copies and finishing early still moves on by one step.
function nextDue(t, today) {
  const base = t.due || today;
  const after = base > today ? base : today;
  return nextAfter(t.repeat, base, after);
}

/* -------------------------------- subtasks ------------------------------- */

function normSubs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = {};
  for (const s of raw) {
    if (out.length >= MAX_SUBS) break;
    const o = typeof s === 'string' ? { title: s } : s;
    if (!o || typeof o !== 'object') continue;
    const title = cleanTitle(o.title).slice(0, MAX_SUB_TITLE);
    if (!title) continue;
    let id = typeof o.id === 'string' && /^[A-Za-z0-9_-]{2,40}$/.test(o.id) ? o.id : newId('s');
    while (seen[id]) id = newId('s');
    seen[id] = 1;
    out.push({ id: id, title: title, done: !!o.done });
  }
  return out;
}

function subProgress(t) {
  const subs = t.subs || [];
  if (!subs.length) return null;
  return subs.filter(function (s) { return s.done; }).length + '/' + subs.length;
}

// A subtask by 1-based position ("2"), id, or part of its title.
function findSub(t, ref) {
  const subs = t.subs || [];
  const r = str(ref).trim();
  if (!r) throw new Error('empty subtask reference');
  if (/^\d{1,3}$/.test(r)) {
    const i = Number(r) - 1;
    if (i >= 0 && i < subs.length) return subs[i];
    throw new Error('no subtask number ' + r + ' (the task has ' + subs.length + ')');
  }
  const byId = subs.find(function (s) { return s.id === r; });
  if (byId) return byId;
  const low = r.toLowerCase();
  const exact = subs.filter(function (s) { return s.title.toLowerCase() === low; });
  if (exact.length === 1) return exact[0];
  const part = subs.filter(function (s) { return s.title.toLowerCase().indexOf(low) >= 0; });
  if (part.length === 1) return part[0];
  if (!part.length) throw new Error('no subtask matching "' + r + '"');
  throw new Error('several subtasks match "' + r + '"; use its number');
}

/* ------------------------------ task shape ------------------------------- */

function normTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = cleanTitle(raw.title);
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
  const rep = cleanRepeat(raw.repeat);
  if (rep) {
    t.repeat = rep;
    if (!t.due) t.due = firstOnOrAfter(rep, todayStr());
  }
  const subs = normSubs(raw.subs);
  if (subs.length) t.subs = subs;
  if (t.done && typeof raw.next === 'string' && /^[A-Za-z0-9_-]{2,40}$/.test(raw.next)) t.next = raw.next;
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
  const o = {
    id: t.id,
    title: t.title,
    due: t.due || null,
    priority: t.prio === 1 ? 'high' : 'normal',
    done: !!t.done,
    state: dueState(t, today),
    repeat: repeatCode(t.repeat),
    source: t.source || null
  };
  if (t.repeat) o.repeatText = repeatLabel(t.repeat, false);
  if (t.subs && t.subs.length) {
    o.subtasks = t.subs.map(function (s, i) { return { n: i + 1, title: s.title, done: s.done }; });
    o.progress = subProgress(t);
  }
  return o;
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
  if (t.repeat) parts.push('重复 ' + repeatLabel(t.repeat, true));
  if (t.subs && t.subs.length) parts.push('子任务 ' + subProgress(t));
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

function asList(v) {
  if (v === undefined || v === null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

/*
 * Mark a task done / not done, keeping a repeating series going.
 *  - done on a repeating task: its next occurrence is added right after it
 *    (same title, priority, repeat, subtasks unticked) unless it already was;
 *  - reopened: the occurrence it spawned goes away again if it is still open
 *    and untouched (an accidental tick undone leaves no copy behind).
 * Returns { next, dropped } (tasks) for the caller's answer.
 */
function setDone(tasks, t, done, today) {
  const out = { next: null, dropped: null };
  if (done && !t.done) {
    t.done = true;
    t.doneAt = Date.now();
    if (t.repeat) {
      const existing = t.next && tasks.find(function (x) { return x.id === t.next; });
      if (existing) { out.next = existing; return out; }
      if (tasks.length >= MAX_TASKS) return out;
      const n = {
        id: newId(),
        title: t.title,
        due: nextDue(t, today),
        prio: t.prio,
        done: false,
        createdAt: Date.now(),
        doneAt: null,
        source: t.source || null,
        repeat: t.repeat
      };
      if (t.subs && t.subs.length) n.subs = t.subs.map(function (s) { return { id: newId('s'), title: s.title, done: false }; });
      tasks.splice(tasks.indexOf(t) + 1, 0, n);
      t.next = n.id;
      out.next = n;
    }
  } else if (!done && t.done) {
    t.done = false;
    t.doneAt = null;
    if (t.next) {
      const i = tasks.findIndex(function (x) { return x.id === t.next; });
      const n = i >= 0 ? tasks[i] : null;
      if (n && !n.done && !(n.subs || []).some(function (s) { return s.done; })) {
        tasks.splice(i, 1);
        out.dropped = n;
      }
      delete t.next;
    }
  }
  return out;
}

// Skip this occurrence of a repeating task: its due day moves to the next
// occurrence that is not in the past, and its subtasks are unticked.
function skipOccurrence(t, today) {
  if (!t.repeat) throw new Error('only a repeating task can skip an occurrence');
  if (t.done) throw new Error('the task is already done');
  const base = t.due || today;
  let n = nextAfter(t.repeat, base, base);
  for (let i = 0; i < 800 && n < today; i++) n = nextAfter(t.repeat, base, n);
  t.due = n;
  if (t.subs) t.subs.forEach(function (s) { s.done = false; });
}

/*
 * Apply an edit from `a` to task `t` (shared by the page and todo_update).
 * Validates everything before changing anything. Fields: title, due, priority,
 * repeat, subtasks (replace the checklist), subtasks_add / subtasks_done /
 * subtasks_undone / subtasks_remove (positions, ids or title parts), sub (one
 * page op: { op: add|toggle|rename|remove|clear-done, id, title }), skip, done.
 */
function applyEdit(tasks, t, a, today) {
  let title, due, prio, repeat, subs, done;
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
  if (a.repeat !== undefined) {
    const dueFor = due !== undefined ? due : t.due;
    repeat = parseRepeat(a.repeat, dueFor);
  }
  const effRepeat = repeat !== undefined ? repeat : t.repeat;
  if (due === null && effRepeat) {
    if (repeat !== undefined) due = firstOnOrAfter(effRepeat, today);
    else throw new Error('a repeating task needs a due date; set repeat to none first');
  }
  if (a.done !== undefined) done = a.done === true || a.done === 'true' || a.done === 1;

  // subtasks on a working copy
  let work = (t.subs || []).map(function (s) { return { id: s.id, title: s.title, done: s.done }; });
  let subsTouched = false;
  if (a.subtasks !== undefined && a.subtasks !== null) {
    work = normSubs(asList(a.subtasks));
    subsTouched = true;
  }
  const tmp = { subs: work };
  const picks = function (list) { return asList(list).map(function (r) { return findSub(tmp, r); }); };
  const toDone = picks(a.subtasks_done);
  const toUndo = picks(a.subtasks_undone);
  const toDrop = picks(a.subtasks_remove);
  toDone.forEach(function (s) { s.done = true; subsTouched = true; });
  toUndo.forEach(function (s) { s.done = false; subsTouched = true; });
  if (toDrop.length) { work = work.filter(function (s) { return toDrop.indexOf(s) < 0; }); subsTouched = true; }
  for (const x of asList(a.subtasks_add)) {
    const st = cleanTitle(typeof x === 'object' && x ? x.title : x).slice(0, MAX_SUB_TITLE);
    if (!st) continue;
    if (work.length >= MAX_SUBS) throw new Error('at most ' + MAX_SUBS + ' subtasks per task');
    work.push({ id: newId('s'), title: st, done: false });
    subsTouched = true;
  }
  if (a.sub && typeof a.sub === 'object') {
    const op = str(a.sub.op);
    const sid = str(a.sub.id);
    const it = sid ? work.find(function (s) { return s.id === sid; }) : null;
    if (op === 'add') {
      const st = cleanTitle(a.sub.title).slice(0, MAX_SUB_TITLE);
      if (!st) throw new Error('subtask title cannot be empty');
      if (work.length >= MAX_SUBS) throw new Error('at most ' + MAX_SUBS + ' subtasks per task');
      work.push({ id: newId('s'), title: st, done: false });
    } else if (op === 'clear-done') {
      work = work.filter(function (s) { return !s.done; });
    } else {
      if (!it) throw new Error('that subtask is no longer there');
      if (op === 'toggle') it.done = a.sub.done === undefined ? !it.done : !!a.sub.done;
      else if (op === 'rename') {
        const st = cleanTitle(a.sub.title).slice(0, MAX_SUB_TITLE);
        if (!st) throw new Error('subtask title cannot be empty');
        it.title = st;
      } else if (op === 'remove') work = work.filter(function (s) { return s !== it; });
      else throw new Error('unknown subtask op');
    }
    subsTouched = true;
  }
  if (subsTouched) subs = work;
  const skip = a.skip === true || a.skip === 'true';
  if (skip && !effRepeat) throw new Error('only a repeating task can skip an occurrence');

  // everything checked: apply
  if (title !== undefined) t.title = title.slice(0, MAX_TITLE);
  if (due !== undefined) t.due = due;
  if (prio !== undefined) t.prio = prio;
  if (repeat !== undefined) {
    if (repeat) {
      t.repeat = repeat;
      if (!t.due) t.due = firstOnOrAfter(repeat, today);
    } else delete t.repeat;
  }
  if (subs !== undefined) {
    if (subs.length) t.subs = subs; else delete t.subs;
  }
  if (skip) skipOccurrence(t, today);
  let flow = { next: null, dropped: null };
  if (done !== undefined) flow = setDone(tasks, t, done, today);
  return flow;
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
  let due = resolveDue(a.due, today);
  const prio = resolvePriority(a.priority === undefined ? a.prio : a.priority);
  const repeat = parseRepeat(a.repeat, due) || null;
  if (repeat && !due) due = firstOnOrAfter(repeat, today);
  const subs = normSubs(asList(a.subtasks));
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
  if (repeat) t.repeat = repeat;
  if (subs.length) t.subs = subs;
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
  let flow = { next: null };
  if (!t.done) {
    flow = setDone(tasks, t, true, today);
    await saveTasks(ctx, tasks);
    await afterWrite(ctx, tasks, today);
  }
  const res = { ok: true, done: [publicTask(t, today)], counts: counts(tasks, today) };
  if (flow.next) res.next = publicTask(flow.next, today);
  return res;
}

// todo_update tool and the page's edits: id (or match for the tool), then any
// of the fields applyEdit takes.
export async function todoUpdate(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const tasks = await loadTasks(ctx);
  const found = findTask(tasks, a, today);
  if (found.result) return found.result;
  const t = found.task;
  const flow = applyEdit(tasks, t, a, today);
  await saveTasks(ctx, tasks);
  await afterWrite(ctx, tasks, today);
  const res = { ok: true, task: publicTask(t, today), counts: counts(tasks, today) };
  if (flow.next) res.next = publicTask(flow.next, today);
  if (flow.dropped) res.dropped = publicTask(flow.dropped, today);
  return res;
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

/* ============================== TEAM LISTS ============================== */

function hash36(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function teamKey(roomId) {
  const id = str(roomId).trim();
  if (!id) throw new Error('room is required');
  const safe = id.replace(/[^A-Za-z0-9._:@-]/g, '_').slice(0, 100);
  return TEAM_PREFIX + (safe === id ? safe : safe + '~' + hash36(id));
}

function person(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const p = { id: str(raw.id).slice(0, 120), name: cleanTitle(raw.name).slice(0, 80) };
  if (!p.id && !p.name) return null;
  if (!p.name) p.name = p.id;
  return p;
}

function normTeamItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = cleanTitle(raw.title);
  if (!title) return null;
  const it = {
    id: (typeof raw.id === 'string' && /^[A-Za-z0-9_-]{2,40}$/.test(raw.id)) ? raw.id : newId('m'),
    title: title.slice(0, MAX_TITLE),
    due: isValidDate(raw.due) ? raw.due : null,
    done: !!raw.done,
    doneAt: raw.done ? (Number(raw.doneAt) || Date.now()) : null,
    doneBy: raw.done ? person(raw.doneBy) : null,
    assignee: person(raw.assignee),
    by: person(raw.by),
    createdAt: Number(raw.createdAt) || Date.now(),
    source: null
  };
  if (raw.source && typeof raw.source === 'object') {
    const s = { by: str(raw.source.by).slice(0, 80), seq: Number(raw.source.seq) || 0 };
    if (s.by || s.seq) it.source = s;
  }
  return it;
}

function normTeamDoc(raw, room) {
  const d = { v: 1, room: { id: str(room && room.id), name: str(room && room.name).slice(0, 80) }, items: [], people: {}, updatedAt: 0 };
  if (raw && typeof raw === 'object') {
    if (raw.room && typeof raw.room === 'object') {
      if (!d.room.id) d.room.id = str(raw.room.id);
      if (!d.room.name) d.room.name = str(raw.room.name).slice(0, 80);
    }
    if (Array.isArray(raw.items)) {
      const seen = {};
      for (const r of raw.items) {
        const it = normTeamItem(r);
        if (!it || seen[it.id]) continue;
        seen[it.id] = 1;
        d.items.push(it);
      }
    }
    if (raw.people && typeof raw.people === 'object') {
      for (const k of Object.keys(raw.people).slice(0, 200)) {
        const n = cleanTitle(raw.people[k]).slice(0, 80);
        if (k && n) d.people[k.slice(0, 120)] = n;
      }
    }
    d.updatedAt = Number(raw.updatedAt) || 0;
  }
  return d;
}

function roomArg(a) {
  const r = a.room;
  if (r && typeof r === 'object') return { id: str(r.id).trim(), name: cleanTitle(r.name).replace(/^#/, '').slice(0, 80) };
  return { id: str(r).trim(), name: cleanTitle(a.roomName).replace(/^#/, '').slice(0, 80) };
}

// The person the call runs for (ctx.me), falling back to what the page says.
function whoAmI(ctx, a) {
  const m = person(ctx && ctx.me) || person(a && a.me);
  return m || { id: '', name: '' };
}

function isMine(it, me) {
  if (!it.assignee) return false;
  if (me.id && it.assignee.id) return it.assignee.id === me.id;
  return !!me.name && it.assignee.name === me.name;
}

function teamCounts(items, today, me) {
  const c = { open: 0, overdue: 0, today: 0, mine: 0, unassigned: 0, done: 0 };
  for (const it of items) {
    if (it.done) { c.done++; continue; }
    c.open++;
    if (!it.assignee) c.unassigned++;
    else if (isMine(it, me)) c.mine++;
    const st = dueState(it, today);
    if (st === 'overdue') c.overdue++;
    else if (st === 'today') c.today++;
  }
  return c;
}

function teamStatusLine(c, zh) {
  if (!c.open) return { short: '', line: '' };
  let line;
  if (zh) {
    line = '团队待办：' + c.open + ' 件未完成';
    if (c.mine) line += '，' + c.mine + ' 件是你的';
    if (c.overdue) line += '，' + c.overdue + ' 件逾期';
  } else {
    line = 'Team to-dos: ' + c.open + ' open';
    if (c.mine) line += ', ' + c.mine + ' yours';
    if (c.overdue) line += ', ' + c.overdue + ' overdue';
  }
  return { short: c.open > 99 ? '99+' : String(c.open), line: cut(line, 80) };
}

async function pushTeamStatus(ctx, doc, today, me, zh) {
  try {
    const l = teamStatusLine(teamCounts(doc.items, today, me), zh);
    await ctx.space.status.set(TEAM_SLOT, l.short, l.line, { room: doc.room.id });
  } catch (e) { /* rate limited or not available */ }
}

function cmpTeamOpen(a, b, today) {
  const c = cmpOpen(a, b, today);
  return c;
}

function sortTeam(items, today) {
  const open = items.filter(function (x) { return !x.done; }).sort(function (x, y) { return cmpTeamOpen(x, y, today); });
  const done = items.filter(function (x) { return x.done; }).sort(function (x, y) { return (y.doneAt || 0) - (x.doneAt || 0); });
  return open.concat(done);
}

function publicTeamItem(it, today, me, room) {
  const o = {
    id: it.id,
    title: it.title,
    due: it.due || null,
    done: !!it.done,
    state: dueState(it, today),
    assignee: it.assignee ? it.assignee.name : null,
    mine: isMine(it, me),
    addedBy: it.by ? it.by.name : null
  };
  if (it.done && it.doneBy) o.doneBy = it.doneBy.name;
  if (room) o.channel = room.name || room.id;
  return o;
}

async function loadTeam(ctx, room) {
  const key = teamKey(room.id);
  const raw = await ctx.space.storage.get(key, { scope: 'space' });
  const doc = normTeamDoc(raw, room);
  doc.room.id = room.id || doc.room.id;
  if (room.name) doc.room.name = room.name;
  return { key: key, doc: doc, existed: !!raw };
}

function readOnlyError(e) {
  const code = e && (e.code || (e.data && e.data.code));
  const msg = str(e && e.message);
  return code === 'viewer_read_only' || /observer|read[ -]?only/i.test(msg);
}

// Save a team list. Observers may not write space storage: their calls come
// back as { ok: false, readOnly: true } rather than an exception.
async function saveTeam(ctx, key, doc, me) {
  if (me.id && me.name) doc.people[me.id] = me.name;
  // drop the oldest finished items past the cap
  if (doc.items.length > MAX_TEAM_ITEMS) {
    const done = doc.items.filter(function (x) { return x.done; })
      .sort(function (x, y) { return (x.doneAt || 0) - (y.doneAt || 0); });
    const drop = {};
    for (let i = 0; i < done.length && doc.items.length - Object.keys(drop).length > MAX_TEAM_ITEMS; i++) drop[done[i].id] = 1;
    doc.items = doc.items.filter(function (x) { return !drop[x.id]; });
  }
  doc.updatedAt = Date.now();
  try {
    await ctx.space.storage.set(key, doc, { scope: 'space' });
    return null;
  } catch (e) {
    if (readOnlyError(e)) return { ok: false, readOnly: true, message: 'observers can look at the team list but cannot change it' };
    throw e;
  }
}

// An assignee from what a caller gives: 'me', null/'none', { id, name }, or a
// name (matched against the people this channel's list has seen).
function resolveAssignee(raw, doc, me) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === false) return null;
  if (typeof raw === 'object') {
    const p = person(raw);
    if (p && p.id && me.id && p.id === me.id) return { id: me.id, name: me.name || p.name };
    return p;
  }
  const s = cleanTitle(raw).replace(/^@/, '');
  const low = s.toLowerCase();
  if (!s || low === 'none' || low === 'nobody' || low === 'unassigned' || s === '不指派' || s === '无') return null;
  if (low === 'me' || low === 'myself' || s === '我' || s === '自己') {
    if (!me.id && !me.name) throw new Error('who "me" is is not known here');
    return { id: me.id, name: me.name || me.id };
  }
  const ids = Object.keys(doc.people);
  const exact = ids.filter(function (k) { return doc.people[k].toLowerCase() === low; });
  if (exact.length === 1) return { id: exact[0], name: doc.people[exact[0]] };
  const part = ids.filter(function (k) { return doc.people[k].toLowerCase().indexOf(low) >= 0; });
  if (part.length === 1) return { id: part[0], name: doc.people[part[0]] };
  if (part.length > 1) throw new Error('several people match "' + s + '": ' + part.map(function (k) { return doc.people[k]; }).join(', '));
  // someone this list has not seen yet: keep the name
  return { id: '', name: s.slice(0, 80) };
}

function teamAnswer(doc, today, me, extra) {
  const res = {
    ok: true,
    today: today,
    room: doc.room,
    me: me,
    people: Object.keys(doc.people).map(function (k) { return { id: k, name: doc.people[k] }; }),
    counts: teamCounts(doc.items, today, me),
    items: sortTeam(doc.items, today),
    updatedAt: doc.updatedAt
  };
  return Object.assign(res, extra || {});
}

function findTeamItem(doc, a) {
  const id = str(a.id).trim();
  if (id) return doc.items.find(function (x) { return x.id === id; }) || null;
  return null;
}

// Change one item in place from `a` (title / due / done / assignee).
function applyTeamEdit(it, a, doc, today, me) {
  let title, due, assignee, done;
  if (a.title !== undefined && a.title !== null) {
    title = cleanTitle(a.title);
    if (!title) throw new Error('title cannot be empty');
  }
  if (a.due !== undefined) {
    const s = str(a.due).trim().toLowerCase();
    due = (s === '' || s === 'none' || s === 'null') ? null : resolveDue(s, today);
  }
  if (a.assignee !== undefined) assignee = resolveAssignee(a.assignee, doc, me);
  if (a.done !== undefined) done = a.done === true || a.done === 'true' || a.done === 1;
  if (title !== undefined) it.title = title.slice(0, MAX_TITLE);
  if (due !== undefined) it.due = due;
  if (assignee !== undefined) {
    it.assignee = assignee;
    if (assignee && assignee.id) doc.people[assignee.id] = assignee.name;
  }
  if (done !== undefined && done !== it.done) {
    it.done = done;
    it.doneAt = done ? Date.now() : null;
    it.doneBy = done ? (me.id || me.name ? { id: me.id, name: me.name || me.id } : null) : null;
  }
}

function langZh(a) { return str(a.lang).toLowerCase().indexOf('en') !== 0; }

// The channel-head page: read a channel's list (and set its head line).
export async function teamGet(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const room = roomArg(a);
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const t = await loadTeam(ctx, room);
  // `touch`: the page is open on this channel, so the list exists from now on
  // (agents can name the channel) and this person is one the list knows
  let readOnly = false;
  if (a.touch && room.id && (!t.existed || (me.id && me.name && t.doc.people[me.id] !== me.name))) {
    try {
      const refused = await saveTeam(ctx, t.key, t.doc, me);
      if (refused) readOnly = true;
      else t.existed = true;
    } catch (e) { /* not now */ }
  }
  await pushTeamStatus(ctx, t.doc, today, me, langZh(a));
  return teamAnswer(t.doc, today, me, { existed: t.existed, readOnly: readOnly });
}

export async function teamAdd(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const room = roomArg(a);
  const title = cleanTitle(a.title === undefined ? a.text : a.title);
  if (!title) throw new Error('title is required');
  const today = pickToday(a);
  const due = resolveDue(a.due, today);
  const me = whoAmI(ctx, a);
  const t = await loadTeam(ctx, room);
  const assignee = resolveAssignee(a.assignee === undefined ? null : a.assignee, t.doc, me) || null;
  if (t.doc.items.filter(function (x) { return !x.done; }).length >= MAX_TEAM_ITEMS) {
    throw new Error('this channel already has ' + MAX_TEAM_ITEMS + ' open team to-dos');
  }
  const it = {
    id: newId('m'),
    title: title.slice(0, MAX_TITLE),
    due: due,
    done: false,
    doneAt: null,
    doneBy: null,
    assignee: assignee,
    by: me.id || me.name ? { id: me.id, name: me.name || me.id } : null,
    createdAt: Date.now(),
    source: null
  };
  if (a.source && typeof a.source === 'object') {
    const s = { by: str(a.source.by).slice(0, 80), seq: Number(a.source.seq) || 0 };
    if (s.by || s.seq) it.source = s;
    if (a.source.byId && s.by) t.doc.people[str(a.source.byId).slice(0, 120)] = s.by;
  }
  if (assignee && assignee.id) t.doc.people[assignee.id] = assignee.name;
  t.doc.items.push(it);
  const refused = await saveTeam(ctx, t.key, t.doc, me);
  if (refused) return refused;
  await pushTeamStatus(ctx, t.doc, today, me, langZh(a));
  return teamAnswer(t.doc, today, me, { item: it });
}

export async function teamUpdate(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const room = roomArg(a);
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const t = await loadTeam(ctx, room);
  const it = findTeamItem(t.doc, a);
  if (!it) return { ok: false, gone: true, message: 'that team to-do is no longer on the list' };
  applyTeamEdit(it, a, t.doc, today, me);
  const refused = await saveTeam(ctx, t.key, t.doc, me);
  if (refused) return refused;
  await pushTeamStatus(ctx, t.doc, today, me, langZh(a));
  return teamAnswer(t.doc, today, me, { item: it });
}

export async function teamRemove(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const room = roomArg(a);
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const t = await loadTeam(ctx, room);
  const idx = t.doc.items.findIndex(function (x) { return x.id === str(a.id); });
  if (idx < 0) return { ok: false, gone: true, message: 'that team to-do is no longer on the list' };
  const removed = t.doc.items.splice(idx, 1)[0];
  const refused = await saveTeam(ctx, t.key, t.doc, me);
  if (refused) return refused;
  await pushTeamStatus(ctx, t.doc, today, me, langZh(a));
  return teamAnswer(t.doc, today, me, { removed: [{ item: removed, index: idx }] });
}

export async function teamClearDone(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const room = roomArg(a);
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const t = await loadTeam(ctx, room);
  const removed = [];
  const keep = [];
  t.doc.items.forEach(function (x, i) { if (x.done) removed.push({ item: x, index: i }); else keep.push(x); });
  if (removed.length) {
    t.doc.items = keep;
    const refused = await saveTeam(ctx, t.key, t.doc, me);
    if (refused) return refused;
  }
  return teamAnswer(t.doc, today, me, { removed: removed, count: removed.length });
}

export async function teamRestore(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const room = roomArg(a);
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const t = await loadTeam(ctx, room);
  const list = Array.isArray(a.items) ? a.items.slice(0, MAX_TEAM_ITEMS) : [];
  const fixed = [];
  for (const x of list) {
    const it = x && normTeamItem(x.item);
    if (it) fixed.push({ item: it, index: Math.max(0, Number(x.index) || 0) });
  }
  if (!fixed.length) throw new Error('item is required');
  fixed.sort(function (x, y) { return x.index - y.index; });
  for (const f of fixed) {
    if (t.doc.items.some(function (x) { return x.id === f.item.id; })) f.item.id = newId('m');
    t.doc.items.splice(Math.min(f.index, t.doc.items.length), 0, f.item);
  }
  const refused = await saveTeam(ctx, t.key, t.doc, me);
  if (refused) return refused;
  await pushTeamStatus(ctx, t.doc, today, me, langZh(a));
  return teamAnswer(t.doc, today, me);
}

// Every channel that has a team list: [{ key, doc }].
async function loadAllTeams(ctx) {
  let keys = [];
  try {
    const k = await ctx.space.storage.keys({ scope: 'space' });
    keys = Array.isArray(k) ? k : (k && Array.isArray(k.keys) ? k.keys : []);
  } catch (e) { keys = []; }
  keys = keys.filter(function (k) { return typeof k === 'string' && k.indexOf(TEAM_PREFIX) === 0; }).slice(0, 200);
  const out = [];
  for (const key of keys) {
    let raw = null;
    try { raw = await ctx.space.storage.get(key, { scope: 'space' }); } catch (e) { raw = null; }
    if (!raw) continue;
    const doc = normTeamDoc(raw, null);
    if (!doc.room.id) continue;
    out.push({ key: key, doc: doc });
  }
  return out;
}

// For the Task Pad page: open team to-dos assigned to me, in every channel.
export async function teamMine(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const all = await loadAllTeams(ctx);
  const items = [];
  for (const t of all) {
    for (const it of t.doc.items) {
      if (it.done || !isMine(it, me)) continue;
      items.push(Object.assign({}, it, { room: t.doc.room }));
    }
  }
  items.sort(function (x, y) { return cmpOpen(x, y, today); });
  return { ok: true, today: today, me: me, items: items };
}

// A channel by id or (part of) its name among the channels that have a list.
function pickChannel(all, ref) {
  const r = cleanTitle(ref).replace(/^#/, '').toLowerCase();
  if (!r) return { list: all };
  const byId = all.filter(function (t) { return t.doc.room.id.toLowerCase() === r; });
  if (byId.length) return { one: byId[0] };
  const exact = all.filter(function (t) { return t.doc.room.name.toLowerCase() === r; });
  if (exact.length === 1) return { one: exact[0] };
  const part = all.filter(function (t) { return t.doc.room.name.toLowerCase().indexOf(r) >= 0; });
  if (part.length === 1) return { one: part[0] };
  if (part.length > 1 || exact.length > 1) return { ambiguous: (exact.length > 1 ? exact : part).map(function (t) { return t.doc.room; }) };
  return { none: true };
}

function noChannel(ref, all) {
  return {
    ok: false,
    message: 'no channel team list matches "' + ref + '". A channel gets its list once someone opens 团队待办 (Team to-dos) on its head or adds a message to it.',
    channels: all.map(function (t) { return t.doc.room.name || t.doc.room.id; })
  };
}

export async function teamToolList(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const all = await loadAllTeams(ctx);
  const pick = pickChannel(all, a.channel);
  if (pick.none) return noChannel(a.channel, all);
  if (pick.ambiguous) return { ok: false, needMore: true, message: 'several channels match; give the full name', channels: pick.ambiguous };
  const chosen = pick.one ? [pick.one] : pick.list;
  const status = a.status === 'done' || a.status === 'all' ? a.status : 'open';
  const who = str(a.assigned).toLowerCase();
  const channels = [];
  for (const t of chosen) {
    let items = sortTeam(t.doc.items, today);
    if (status === 'open') items = items.filter(function (x) { return !x.done; });
    else if (status === 'done') items = items.filter(function (x) { return x.done; });
    if (who === 'me') items = items.filter(function (x) { return isMine(x, me); });
    else if (who === 'unassigned') items = items.filter(function (x) { return !x.assignee; });
    if (!items.length && !pick.one) continue;
    channels.push({
      channel: t.doc.room.name || t.doc.room.id,
      channelId: t.doc.room.id,
      counts: teamCounts(t.doc.items, today, me),
      items: items.slice(0, 100).map(function (x) { return publicTeamItem(x, today, me, null); })
    });
  }
  return { ok: true, today: today, me: me.name || me.id || null, channels: channels };
}

export async function teamToolAdd(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const all = await loadAllTeams(ctx);
  if (!cleanTitle(a.channel)) return { ok: false, message: 'channel is required', channels: all.map(function (t) { return t.doc.room.name || t.doc.room.id; }) };
  const pick = pickChannel(all, a.channel);
  if (pick.none) return noChannel(a.channel, all);
  if (pick.ambiguous) return { ok: false, needMore: true, message: 'several channels match; give the full name', channels: pick.ambiguous };
  const room = pick.one.doc.room;
  const res = await teamAdd({ room: room, title: a.title, due: a.due, assignee: a.assignee, today: a.today }, ctx);
  if (!res.ok) return res;
  const today = res.today;
  return { ok: true, channel: room.name || room.id, item: publicTeamItem(res.item, today, res.me, null), counts: res.counts };
}

export async function teamToolUpdate(args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  const today = pickToday(a);
  const me = whoAmI(ctx, a);
  const all = await loadAllTeams(ctx);
  let pool = all;
  if (cleanTitle(a.channel)) {
    const pick = pickChannel(all, a.channel);
    if (pick.none) return noChannel(a.channel, all);
    if (pick.ambiguous) return { ok: false, needMore: true, message: 'several channels match; give the full name', channels: pick.ambiguous };
    pool = [pick.one];
  }
  const id = str(a.id).trim();
  let hits = [];
  if (id) {
    for (const t of pool) for (const it of t.doc.items) if (it.id === id) hits.push({ t: t, it: it });
    if (!hits.length) throw new Error('no team to-do with id ' + id);
  } else {
    const m = cleanTitle(a.match).toLowerCase();
    if (!m) throw new Error('give id, or match (part of the title)');
    const exact = [], part = [];
    for (const t of pool) for (const it of t.doc.items) {
      if (it.done) continue;
      const lt = it.title.toLowerCase();
      if (lt === m) exact.push({ t: t, it: it });
      else if (lt.indexOf(m) >= 0) part.push({ t: t, it: it });
    }
    hits = exact.length ? exact : part;
    if (!hits.length) throw new Error('no open team to-do matching "' + m + '"');
    if (hits.length > 1) {
      return { ok: false, needMore: true, message: 'several open team to-dos match; call again with an id or a longer match',
        candidates: hits.slice(0, 20).map(function (h) { return publicTeamItem(h.it, today, me, h.t.doc.room); }) };
    }
  }
  const h = hits[0];
  const room = h.t.doc.room;
  const res = await teamUpdate({ room: room, id: h.it.id, title: a.title, due: a.due, done: a.done, assignee: a.assignee, today: a.today }, ctx);
  if (!res.ok) return res;
  return { ok: true, channel: room.name || room.id, item: publicTeamItem(res.item, res.today, res.me, null), counts: res.counts };
}
