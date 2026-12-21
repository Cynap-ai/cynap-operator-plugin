/**
 * Secretary App, read actions, records-only variant: list free time and upcoming bookings.
 * Free time is the Owner-confirmed business hours in the Org's IANA timezone minus the bookings this App
 * recorded. No calendar is read: every free-time answer says it did not check Google Calendar. Creates nothing.
 */
import { createHash } from 'node:crypto';
import type { CynapContext } from '@cynap/sdk';

// ---- BEGIN SECRETARY SHARED CORE ----
// Byte-identical in secretary-bookings-read/handler.ts and secretary-bookings-write/handler.ts.
// Handlers are single files with no sibling imports, so the core is repeated; the proof package
// (proofs/secretary) fails if the two copies diverge.

export const APP_ID = 'secretary';
export const ENTITY = 'booking';
export const TABLE = 'typed_booking';
/** Owner-confirmed business hours and timezone, read through get_context. This App never writes it. */
export const HOURS_DOCUMENT = 'secretary_business_hours';
/** Every free-time answer carries this. Records-only: no calendar is read or written. */
export const CALENDAR_NOTICE =
  'Secretary did not check Google Calendar or any other calendar. Free time is your configured business hours minus the bookings Secretary recorded in your workspace.';
export const RECORDS_ONLY_NOTICE = 'Bookings are records in your Cynap workspace only. None is a Google Calendar event.';
export const MIN_DURATION_MINUTES = 15;
export const MAX_DURATION_MINUTES = 480;
export const MAX_HORIZON_DAYS = 180;
export const MAX_RANGE_DAYS = 14;
const MAX_WINDOWS_PER_DAY = 4;
const MAX_INTERVALS = 200;
const PAGE_LIMIT = 50;
const MAX_PAGES = 10;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const OPERATION_KEY = /^[A-Za-z0-9._:-]{8,64}$/;
export const BOOKING_ID = /^sc_bk_[0-9a-f]{24}$/;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::00(?:\.000)?)?(Z|[+-]\d{2}:\d{2})$/;
const WINDOW = /^([01]\d|2[0-4]):([0-5]\d)\s*-\s*([01]\d|2[0-4]):([0-5]\d)$/;
export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

export type Row = Record<string, unknown>;
type Action = (ctx: CynapContext, args: unknown) => Promise<Row>;

/** Every refusal ends the run as failed; the code is matchable in the error message. */
export class SecretaryRefusal extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`secretary_refused:${code}`);
    this.name = 'SecretaryRefusal';
    this.code = code;
  }
}

function refuse(code: string): never {
  throw new SecretaryRefusal(code);
}

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function object(value: unknown, code: string): Row {
  if (!isRow(value)) refuse(code);
  return value;
}

function onlyKeys(value: Row, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) refuse('unknown_input_key');
}

export function text(value: unknown, max: number, required: boolean): string | null {
  if (value === undefined || value === null) return required ? refuse('invalid_input') : null;
  if (typeof value !== 'string') refuse('invalid_input');
  const trimmed = value.trim();
  if (trimmed.length === 0) return required ? refuse('invalid_input') : null;
  if (trimmed.length > max) refuse('invalid_input');
  return trimmed;
}

function int(value: unknown, min: number, max: number, code: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) refuse(code);
  return value;
}

function optionalInt(value: unknown, min: number, max: number, fallback: number): number {
  return value === undefined ? fallback : int(value, min, max, 'invalid_input');
}

export function operationKey(value: unknown): string {
  if (typeof value !== 'string' || !OPERATION_KEY.test(value)) refuse('invalid_operation_key');
  return value;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRow(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

/** SHA-256 over the canonical JSON of a normalized request. Same key + same digest replays. */
export function requestDigest(request: Row): string {
  return sha256(JSON.stringify(canonical(request)));
}

/** Deterministic id per App, write kind and operation key: a retry addresses the same record. */
export function bookingId(kind: 'book' | 'reschedule', key: string): string {
  return `sc_bk_${sha256(`${APP_ID}|${kind}|${key}`).slice(0, 24)}`;
}

export function bookingRef(id: string): string {
  return `BK-${id.slice(-8).toUpperCase()}`;
}

/** A tool failure is a refusal with a matchable code, never a success-shaped result. */
function classifyToolError(error: unknown, notFoundCode: string | null): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/credits?[_ ]exhausted/i.test(message)) refuse('credits_exhausted');
  if (/subscription[_ ](lapsed|inactive|expired|cancel+ed)/i.test(message)) refuse('subscription_lapsed');
  if (notFoundCode && /not[_ ]found|no such document|unknown document/i.test(message)) refuse(notFoundCode);
  refuse('tool_call_refused');
}

async function callTool<T>(call: () => Promise<T>, notFoundCode: string | null = null): Promise<T> {
  try {
    return await call();
  } catch (error) {
    return classifyToolError(error, notFoundCode);
  }
}

// ---- time: Org IANA timezone, DST-correct, no dependency ----

interface LocalParts {
  readonly date: string;
  readonly minutes: number;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

/** Refuses not_ready unless the runtime knows the IANA zone. */
function assertTimeZone(timeZone: string): void {
  try {
    zoneFormatter(timeZone);
  } catch {
    refuse('not_ready');
  }
}

/** Wall-clock date and minute-of-day of an instant in a zone. */
export function localParts(ms: number, timeZone: string): LocalParts {
  const parts = Object.fromEntries(zoneFormatter(timeZone).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function dateUtcMs(date: string): number {
  const match = LOCAL_DATE.exec(date);
  if (!match) refuse('invalid_time');
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function offsetMs(ms: number, timeZone: string): number {
  const local = localParts(ms, timeZone);
  return dateUtcMs(local.date) + local.minutes * MINUTE_MS - Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/** The UTC instant of a wall-clock minute on a local date, resolved with the offset in force at that instant. */
export function zonedToUtc(date: string, minutes: number, timeZone: string): number {
  const wall = dateUtcMs(date) + minutes * MINUTE_MS;
  const first = wall - offsetMs(wall, timeZone);
  return wall - offsetMs(first, timeZone);
}

export function addDays(date: string, days: number): string {
  return new Date(dateUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function weekday(date: string): number {
  return new Date(dateUtcMs(date)).getUTCDay();
}

/** A calendar date that really exists, for example not the thirtieth of February. */
function validDate(year: number, month: number, day: number): boolean {
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

/** Strict ISO 8601 instant with an explicit offset, whole minutes only. Anything else refuses invalid_time. */
export function parseInstant(value: unknown): number {
  if (typeof value !== 'string' || value.length > 32) refuse('invalid_time');
  const match = INSTANT.exec(value);
  if (!match) refuse('invalid_time');
  const [, y, mo, d, h, mi] = match.map(Number) as number[];
  if (!validDate(y as number, mo as number, d as number) || (h as number) > 23 || (mi as number) > 59) refuse('invalid_time');
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) refuse('invalid_time');
  return ms;
}

export function parseLocalDate(value: unknown): string {
  if (typeof value !== 'string') refuse('invalid_time');
  const match = LOCAL_DATE.exec(value);
  if (!match || !validDate(Number(match[1]), Number(match[2]), Number(match[3]))) refuse('invalid_time');
  return value;
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

// ---- business hours (Owner-confirmed context) ----

export interface BusinessHours {
  readonly timeZone: string;
  /** Index 0 is Sunday. Each window is [startMinute, endMinute) local time, sorted, non-overlapping. */
  readonly weekly: readonly (readonly (readonly [number, number])[])[];
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function unwrapContext(raw: unknown): unknown {
  const value = typeof raw === 'string' ? parseJson(raw) : raw;
  if (isRow(value) && Array.isArray(value.content)) {
    const first = value.content[0];
    if (isRow(first) && typeof first.text === 'string') return parseJson(first.text);
  }
  return value;
}

function line(textValue: string, label: string): string | undefined {
  const wanted = label.toLowerCase();
  for (const raw of textValue.split(/\r\n|\r|\n/)) {
    const head = raw.trimStart();
    if (head.slice(0, wanted.length).toLowerCase() !== wanted) continue;
    const rest = head.slice(wanted.length).trimStart();
    if (!rest.startsWith(':')) continue;
    const value = rest.slice(1).trimStart();
    if (value !== '') return value.trim();
  }
  return undefined;
}

function windowsOf(raw: unknown): readonly (readonly [number, number])[] {
  const entries = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : raw === undefined ? [] : null;
  if (entries === null || entries.length > MAX_WINDOWS_PER_DAY) refuse('not_ready');
  const lower = entries.map((entry) => (typeof entry === 'string' ? entry.trim().toLowerCase() : entry));
  if (lower.length === 1 && (lower[0] === 'closed' || lower[0] === '')) return [];
  const windows = lower.map((entry): readonly [number, number] => {
    const match = typeof entry === 'string' ? WINDOW.exec(entry) : null;
    if (!match) refuse('not_ready');
    const start = Number(match[1]) * 60 + Number(match[2]);
    const end = Number(match[3]) * 60 + Number(match[4]);
    if (start >= end || end > 1440) refuse('not_ready');
    return [start, end] as const;
  });
  const sorted = [...windows].sort((a, b) => a[0] - b[0]);
  sorted.forEach((window, index) => {
    const prior = sorted[index - 1];
    if (prior && prior[1] > window[0]) refuse('not_ready');
  });
  return sorted;
}

/**
 * The Owner editor saves `context/<name>.md`, which only `path` reaches. `document` resolves to
 * `<name>.json`, the operator-pushed form, so it is read only when there is no Owner document.
 */
async function readHoursDocument(ctx: CynapContext): Promise<unknown> {
  try {
    return await ctx.tools.knowledge.queryData('get_context', { path: HOURS_DOCUMENT });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/context not found|pending activation/i.test(message)) throw error;
    return ctx.tools.knowledge.queryData('get_context', { document: HOURS_DOCUMENT });
  }
}

/** Hours and timezone come only from the Owner-confirmed context document. Missing or malformed refuses not_ready. */
export async function readBusinessHours(ctx: CynapContext): Promise<BusinessHours> {
  const raw = await callTool(
    () => readHoursDocument(ctx),
    'not_ready'
  );
  const value = unwrapContext(raw);
  const timeZone = isRow(value) ? value.timezone : typeof value === 'string' ? line(value, 'timezone') : undefined;
  if (typeof timeZone !== 'string' || timeZone.trim().length === 0 || timeZone.length > 64) refuse('not_ready');
  assertTimeZone(timeZone.trim());
  const weeklyRaw = isRow(value) ? value.weekly_hours : undefined;
  if (isRow(value) && !isRow(weeklyRaw)) refuse('not_ready');
  const weekly = WEEKDAYS.map((day) =>
    windowsOf(isRow(weeklyRaw) ? weeklyRaw[day] : typeof value === 'string' ? line(value, day) : undefined));
  if (weekly.every((windows) => windows.length === 0)) refuse('not_ready');
  return { timeZone: timeZone.trim(), weekly };
}

/** The UTC windows of one local date. */
export function dayWindows(hours: BusinessHours, date: string): readonly (readonly [number, number])[] {
  return (hours.weekly[weekday(date)] ?? []).map(
    ([start, end]) => [zonedToUtc(date, start, hours.timeZone), zonedToUtc(date, end, hours.timeZone)] as const);
}

// ---- reads ----

/** Field accessor tolerant of flat and properties-nested row shapes. */
export function col(row: Row, name: string): unknown {
  if (name in row) return row[name];
  return isRow(row.properties) ? row.properties[name] : undefined;
}

interface Page {
  readonly filter: Row;
  readonly limit: number;
  readonly offset?: number;
  readonly sortBy?: string;
  readonly sortOrder?: 'asc' | 'desc';
}

async function findRows(ctx: CynapContext, page: Page): Promise<Row[]> {
  const params: Row = { entity_type: ENTITY, filter: page.filter, limit: page.limit, offset: page.offset ?? 0, fresh: true };
  const sorted = page.sortBy ? { ...params, sort_by: page.sortBy, sort_order: page.sortOrder ?? 'asc' } : params;
  const response = await callTool(() =>
    ctx.tools.knowledge.batchQuery([{ key: 'page', tool: 'knowledge_advanced_query', params: sorted }])
  );
  const result = isRow(response) ? response.page : undefined;
  if (!isRow(result) || !Array.isArray(result.rows) || (isRow(result.meta) && result.meta.error)) refuse('read_failed');
  return result.rows.filter(isRow);
}

export async function findById(ctx: CynapContext, id: string): Promise<Row | null> {
  const rows = (await findRows(ctx, { filter: { id }, limit: 2 })).filter((row) => row.id === id);
  return rows[0] ?? null;
}

/** The record that already holds an operation key, as a book/reschedule key or as a cancel key. */
export async function findByOperationKey(ctx: CynapContext, key: string): Promise<Row | null> {
  const created = await findRows(ctx, { filter: { operation_key: key }, limit: 2 });
  const cancelled = await findRows(ctx, { filter: { cancel_operation_key: key }, limit: 2 });
  const rows = [...created, ...cancelled];
  if (rows.length > 1) refuse('read_failed');
  return rows[0] ?? null;
}

export function instantOf(row: Row, name: string): number {
  const value = col(row, name);
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) refuse('read_failed');
  return ms;
}

/**
 * Confirmed bookings this App created that end after `fromMs`, ascending by start. Pages newest-first by
 * start_at and stops once a page reaches bookings that start before the window minus the longest booking.
 */
export async function activeBookingsFrom(ctx: CynapContext, fromMs: number): Promise<readonly Row[]> {
  const floor = fromMs - MAX_DURATION_MINUTES * MINUTE_MS;
  const collected: Row[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = await findRows(ctx, {
      filter: { created_by_app: APP_ID, status: 'confirmed' },
      limit: PAGE_LIMIT, offset: page * PAGE_LIMIT, sortBy: 'start_at', sortOrder: 'desc',
    });
    const own = rows.filter((row) => col(row, 'created_by_app') === APP_ID && col(row, 'status') === 'confirmed');
    collected.push(...own.filter((row) => instantOf(row, 'end_at') > fromMs));
    const last = rows[rows.length - 1];
    if (rows.length < PAGE_LIMIT || (last && instantOf(last, 'start_at') < floor)) {
      return [...collected].sort((a, b) => instantOf(a, 'start_at') - instantOf(b, 'start_at'));
    }
  }
  return refuse('too_many_bookings');
}

/** Free intervals: configured hours minus recorded bookings, from now on, at least `minMinutes` long. */
export function freeIntervals(
  hours: BusinessHours, bookings: readonly Row[], fromDate: string, days: number, minMinutes: number, nowMs: number
): readonly Row[] {
  const busy = bookings.map((row) => [instantOf(row, 'start_at'), instantOf(row, 'end_at')] as const);
  const notBefore = Math.ceil(nowMs / MINUTE_MS) * MINUTE_MS;
  const intervals: Row[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = addDays(fromDate, offset);
    for (const [windowStart, windowEnd] of dayWindows(hours, date)) {
      let cursor = Math.max(windowStart, notBefore);
      const overlapping = busy.filter(([start, end]) => start < windowEnd && end > cursor);
      const segments: (readonly [number, number])[] = [];
      for (const [start, end] of overlapping) {
        if (start > cursor) segments.push([cursor, Math.min(start, windowEnd)]);
        cursor = Math.max(cursor, end);
      }
      if (cursor < windowEnd) segments.push([cursor, windowEnd]);
      for (const [start, end] of segments) {
        if (end - start < minMinutes * MINUTE_MS) continue;
        if (intervals.length >= MAX_INTERVALS) return intervals;
        const local = localParts(start, hours.timeZone);
        const localEnd = localParts(end, hours.timeZone);
        intervals.push({
          start_at: iso(start), end_at: iso(end), minutes: (end - start) / MINUTE_MS, local_date: local.date,
          local_start: `${pad(Math.floor(local.minutes / 60))}:${pad(local.minutes % 60)}`,
          local_end: end === windowEnd && localEnd.date !== local.date ? '24:00'
            : `${pad(Math.floor(localEnd.minutes / 60))}:${pad(localEnd.minutes % 60)}`,
        });
      }
    }
  }
  return intervals;
}

/** The caller-facing projection of a record. Reads only; never fed back into a write. */
export function present(row: Row, timeZone: string | null = null): Row {
  const field = (name: string): unknown => col(row, name) ?? null;
  const start = field('start_at');
  const startMs = typeof start === 'string' ? Date.parse(start) : Number.NaN;
  const zone = timeZone ?? (typeof field('timezone') === 'string' ? (field('timezone') as string) : null);
  const local = zone && Number.isFinite(startMs) ? localParts(startMs, zone) : null;
  return {
    id: row.id ?? null,
    booking_ref: field('booking_ref'),
    status: field('status'),
    start_at: start,
    end_at: field('end_at'),
    duration_minutes: field('duration_minutes') === null ? null : Number(field('duration_minutes')),
    timezone: field('timezone'),
    local_start: local ? `${local.date} ${pad(Math.floor(local.minutes / 60))}:${pad(local.minutes % 60)}` : null,
    title: field('title'),
    attendee_name: field('attendee_name'),
    attendee_email: field('attendee_email'),
    notes: field('notes'),
    revision: field('revision') === null ? null : Number(field('revision')),
    supersedes_booking_id: field('supersedes_booking_id'),
    replaced_by_booking_id: field('replaced_by_booking_id'),
    calendar_event_ref: null,
  };
}

/** Logs carry the action, an outcome code and at most one booking id. Never input or context text. */
async function logOutcome(ctx: CynapContext, action: string, outcome: string, id: string | null): Promise<void> {
  await ctx.log.info('secretary_outcome', { app: APP_ID, action, outcome, booking_id: id });
}

export async function runAction(ctx: CynapContext, actions: Readonly<Record<string, Action>>): Promise<Row> {
  const input = isRow(ctx.input) ? ctx.input : {};
  const action = typeof input.action === 'string' ? input.action : '';
  try {
    const run = Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : undefined;
    if (!run) refuse('unknown_action');
    const result = await run(ctx, input.args);
    const id = typeof result.booking_id === 'string' ? result.booking_id : null;
    await logOutcome(ctx, action, typeof result.outcome === 'string' ? result.outcome : 'ok', id);
    return result;
  } catch (error) {
    await logOutcome(ctx, action, error instanceof SecretaryRefusal ? `refused:${error.code}` : 'error', null);
    throw error;
  }
}
// ---- END SECRETARY SHARED CORE ----

export async function listFreeSlots(ctx: CynapContext, args: unknown): Promise<Row> {
  const value = object(args ?? {}, 'invalid_input');
  onlyKeys(value, ['from_date', 'days', 'min_duration_minutes']);
  const requested = value.from_date === undefined ? null : parseLocalDate(value.from_date);
  const days = optionalInt(value.days, 1, MAX_RANGE_DAYS, 7);
  const minMinutes = optionalInt(value.min_duration_minutes, MIN_DURATION_MINUTES, MAX_DURATION_MINUTES, 30);
  const hours = await readBusinessHours(ctx);
  const now = Date.now();
  const today = localParts(now, hours.timeZone).date;
  const fromDate = requested ?? today;
  if (fromDate < today) refuse('past_time');
  if (fromDate > addDays(today, MAX_HORIZON_DAYS)) refuse('too_far_ahead');
  const fromMs = Math.max(now, zonedToUtc(fromDate, 0, hours.timeZone));
  const bookings = await activeBookingsFrom(ctx, fromMs);
  return {
    calendar_checked: false,
    notice: CALENDAR_NOTICE,
    timezone: hours.timeZone,
    from_date: fromDate,
    days,
    min_duration_minutes: minMinutes,
    intervals: freeIntervals(hours, bookings, fromDate, days, minMinutes, now),
  };
}

export async function listUpcomingBookings(ctx: CynapContext, args: unknown): Promise<Row> {
  const value = object(args ?? {}, 'invalid_input');
  onlyKeys(value, ['limit', 'offset']);
  const limit = optionalInt(value.limit, 1, PAGE_LIMIT, 20);
  const offset = optionalInt(value.offset, 0, PAGE_LIMIT * (MAX_PAGES - 1), 0);
  const hours = await readBusinessHours(ctx);
  const rows = await activeBookingsFrom(ctx, Date.now());
  return {
    calendar_checked: false,
    notice: RECORDS_ONLY_NOTICE,
    timezone: hours.timeZone,
    bookings: rows.slice(offset, offset + limit).map((row) => present(row, hours.timeZone)),
    total: rows.length,
    limit,
    offset,
  };
}

/** A fixed synthetic id no operation key can produce in a real Org: no booking ever carries it. */
const READY_PROBE_ID = bookingId('book', 'cynap-template-readiness-probe');

/**
 * Candidate-only readiness, the same pattern the other App templates use. The template's committed
 * preview-input.json calls it; no public action names it. It proves the booking table is reachable on
 * the bound copy and reads nothing else: zero rows for the fixed id is ready, anything else refuses.
 * It needs no business hours, so a fresh Org's Preview passes before the Owner saves them.
 */
async function checkReady(ctx: CynapContext): Promise<Row> {
  if (await findById(ctx, READY_PROBE_ID)) refuse('not_ready');
  return { outcome: 'ready', ready: true };
}

const READ_ACTIONS: Readonly<Record<string, Action>> = Object.freeze({
  list_free_slots: listFreeSlots,
  list_upcoming_bookings: listUpcomingBookings,
  check_ready: checkReady,
});

export default async function handler(ctx: CynapContext): Promise<Row> {
  return runAction(ctx, READ_ACTIONS);
}
