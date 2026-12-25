/**
 * Bookkeeper App, write actions: create a quote, create a payment request against one quote.
 * Each commit recomputes the plan from its input and the Owner-confirmed business profile and refuses
 * unless the digest equals the previewed one. Writes are field-scoped and compare-and-set guarded through
 * knowledge.executeSql on typed_commercial_document only. No tax document, no provider reach.
 * The run is logged like any other, so it returns an outcome and a document id only, never document content.
 */
import { createHash } from 'node:crypto';
import type { CynapContext } from '@cynap/sdk';

// ---- BEGIN BOOKKEEPER SHARED CORE ----
// Byte-identical in bookkeeper-documents-read/handler.ts and bookkeeper-documents-write/handler.ts.
// Handlers are single files with no sibling imports, so the core is repeated; the proof package
// (proofs/bookkeeper) fails if the two copies diverge.

export const APP_ID = 'bookkeeper';
export const ENTITY = 'commercial_document';
export const TABLE = 'typed_commercial_document';
/** Owner-confirmed business profile, read through get_context. This App never writes it. */
export const PROFILE_DOCUMENT = 'bookkeeper_business_profile';
export const DISCLAIMER = 'This is not a tax document. It is not a tax invoice and not a receipt.';
/** Allowlisted currencies with their fixed ISO 4217 minor-unit exponents. */
export const CURRENCY_EXPONENTS = Object.freeze({ ILS: 2, USD: 2, EUR: 2, GBP: 2, JPY: 0 } as const);
export type Currency = keyof typeof CURRENCY_EXPONENTS;
/** Per-artifact cap in major units; the minor-unit cap is this times 10^exponent. */
export const MAX_TOTAL_MAJOR = 1_000_000;
export const MAX_LINES = 30;
export const MAX_QUANTITY = 10_000;
const OPERATION_KEY = /^[A-Za-z0-9._:-]{8,64}$/;
const DOCUMENT_ID = /^bk_(q|pr)_[0-9a-f]{24}$/;
const PAGE_LIMIT = 50;

export type Row = Record<string, unknown>;
export type DocKind = 'quote' | 'payment_request';

/** Every refusal ends the run as failed; the code is matchable in the error message. */
export class BookkeeperRefusal extends Error {
  readonly code: string;
  constructor(code: string, detail?: 'vat_required') {
    super(`bookkeeper_refused:${code}${detail ? ':' + detail : ''}`);
    this.name = 'BookkeeperRefusal';
    this.code = code;
  }
}

function refuse(code: string): never {
  throw new BookkeeperRefusal(code);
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

function text(value: unknown, max: number, required: boolean): string | null {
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

function currency(value: unknown): Currency {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(CURRENCY_EXPONENTS, value)) {
    refuse('currency_not_allowed');
  }
  return value as Currency;
}

export function capMinor(code: Currency): number {
  return MAX_TOTAL_MAJOR * 10 ** CURRENCY_EXPONENTS[code];
}

function operationKey(value: unknown): string {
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

/** SHA-256 over the canonical JSON of a normalized plan. Preview returns it; commit recomputes it. */
export function planDigest(plan: Row): string {
  return sha256(JSON.stringify(canonical(plan)));
}

/** Deterministic id per App, kind and operation key: a retry addresses the same record. */
export function documentId(kind: DocKind, key: string): string {
  return `bk_${kind === 'quote' ? 'q' : 'pr'}_${sha256(`${APP_ID}|${kind}|${key}`).slice(0, 24)}`;
}

export function docNumber(id: string): string {
  return `${id.startsWith('bk_q_') ? 'Q' : 'PR'}-${id.slice(-8).toUpperCase()}`;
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

export interface BusinessProfile {
  readonly tradingName: string;
  readonly paymentDestination: string;
  readonly vat: 'included' | 'excluded' | null;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function unwrapContext(raw: unknown) {
  const value = typeof raw === 'string' ? parseJson(raw) : raw;
  if (isRow(value) && Array.isArray(value.content)) {
    const first = value.content[0];
    if (isRow(first) && typeof first.text === 'string') return { value: parseJson(first.text), source: first.text };
  }
  return { value, source: raw };
}

// JSON.parse keeps only the last identical key. Count top-level declarations in the
// already validated JSON, skipping quoted text and keys belonging to nested objects.
function countVatKeys(source: string): number {
  let depth = 0;
  let count = 0;
  for (const [token, literal, colon] of source.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/gu)) {
    if (token === '{') depth++;
    else if (token === '}') depth--;
    else if (depth === 1 && colon && JSON.parse(literal!).trim().toLowerCase() === 'vat') count++;
  }
  return count;
}

function profileVat(value: unknown, source: unknown): BusinessProfile['vat'] {
  const declarations = typeof value === 'string'
    ? value.split(/\r\n|\r|\n/).filter(row => /^\s*vat\s*:/i.test(row)).map(row => row.slice(row.indexOf(':') + 1))
    : Object.entries(isRow(value) ? value : {}).filter(([key]) => key.trim().toLowerCase() === 'vat').map(([, v]) => v);
  if (declarations.length !== 1 || typeof declarations[0] !== 'string') return null;
  if (isRow(value) && typeof source === 'string' && countVatKeys(source) !== 1) return null;
  const choice = declarations[0].trim().toLowerCase();
  return choice === 'included' || choice === 'excluded' ? choice : null;
}

function line(textValue: string, label: string): string | undefined {
  const wanted = label.toLowerCase();
  for (const raw of textValue.split(/\r\n|\r|\n/)) {
    const head = raw.trimStart();
    if (head.slice(0, wanted.length).toLowerCase() !== wanted) continue;
    const rest = head.slice(wanted.length).trimStart();
    if (!rest.startsWith(':')) continue;
    const value = rest.slice(1).trimStart();
    if (value !== '') return value;
  }
  return undefined;
}

/**
 * The Owner editor saves `context/<name>.md`, which only `path` reaches. `document` resolves to
 * `<name>.json`, the operator-pushed form, so it is read only when there is no Owner document.
 */
async function readProfileDocument(ctx: CynapContext): Promise<unknown> {
  try {
    return await ctx.tools.knowledge.queryData('get_context', { path: PROFILE_DOCUMENT });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/context not found|pending activation/i.test(message)) throw error;
    return ctx.tools.knowledge.queryData('get_context', { document: PROFILE_DOCUMENT });
  }
}

/** Trading name and payment instructions come only from the Owner-confirmed profile, never from input. */
export async function readBusinessProfile(ctx: CynapContext): Promise<BusinessProfile> {
  const raw = await callTool(
    () => readProfileDocument(ctx),
    'not_ready'
  );
  const { value, source } = unwrapContext(raw);
  const tradingName = isRow(value) ? value.trading_name : typeof value === 'string' ? line(value, 'trading name') : undefined;
  const destination = isRow(value)
    ? value.payment_instructions
    : typeof value === 'string'
      ? line(value, 'payment instructions')
      : undefined;
  if (typeof tradingName !== 'string' || tradingName.trim().length === 0 || tradingName.trim().length > 200) {
    refuse('not_ready');
  }
  if (typeof destination !== 'string' || destination.trim().length === 0 || destination.trim().length > 500) {
    refuse('not_ready');
  }
  return { tradingName: tradingName.trim(), paymentDestination: destination.trim(), vat: profileVat(value, source) };
}

/** An input destination is accepted only as an assertion that must equal the profile's. */
function assertDestination(input: string | null, profile: BusinessProfile): void {
  if (input !== null && input !== profile.paymentDestination) refuse('destination_mismatch');
}

/** Field accessor tolerant of flat and properties-nested row shapes. */
export function col(row: Row, name: string): unknown {
  if (name in row) return row[name];
  return isRow(row.properties) ? row.properties[name] : undefined;
}

async function findRows(ctx: CynapContext, filter: Row, limit: number, offset = 0): Promise<Row[]> {
  const response = await callTool(() =>
    ctx.tools.knowledge.batchQuery([
      { key: 'page', tool: 'knowledge_advanced_query', params: { entity_type: ENTITY, filter, limit, offset, fresh: true } },
    ])
  );
  const page = isRow(response) ? response.page : undefined;
  if (!isRow(page) || !Array.isArray(page.rows) || (isRow(page.meta) && page.meta.error)) refuse('read_failed');
  return page.rows.filter(isRow);
}

export async function findByOperationKey(ctx: CynapContext, key: string): Promise<Row | null> {
  const rows = await findRows(ctx, { operation_key: key }, 2);
  if (rows.length > 1) refuse('read_failed');
  return rows[0] ?? null;
}

export async function findById(ctx: CynapContext, id: string): Promise<Row | null> {
  const rows = (await findRows(ctx, { id }, 2)).filter((row) => row.id === id);
  return rows[0] ?? null;
}

const QUOTE_KEYS = [
  'operation_key', 'counterparty_name', 'counterparty_email', 'currency', 'line_items',
  'total_minor', 'valid_days', 'notes', 'payment_destination',
] as const;
const PAYMENT_KEYS = [
  'operation_key', 'quote_id', 'amount_minor', 'currency', 'due_days', 'notes', 'payment_destination',
] as const;

export interface QuoteLine {
  readonly description: string;
  readonly quantity: number;
  readonly unit_amount_minor: number;
}

export interface QuoteArgs {
  readonly operationKey: string;
  readonly counterpartyName: string;
  readonly counterpartyEmail: string | null;
  readonly currency: Currency;
  readonly lines: readonly QuoteLine[];
  readonly totalMinor: number;
  readonly validDays: number;
  readonly notes: string | null;
  readonly paymentDestination: string | null;
  readonly planDigest: string | null;
}

export function parseQuoteArgs(args: unknown, commit: boolean): QuoteArgs {
  const value = object(args, 'invalid_input');
  onlyKeys(value, commit ? [...QUOTE_KEYS, 'plan_digest'] : QUOTE_KEYS);
  const code = currency(value.currency);
  const cap = capMinor(code);
  if (!Array.isArray(value.line_items) || value.line_items.length < 1 || value.line_items.length > MAX_LINES) {
    refuse('invalid_line_items');
  }
  const lines = value.line_items.map((raw): QuoteLine => {
    const entry = object(raw, 'invalid_line_items');
    onlyKeys(entry, ['description', 'quantity', 'unit_amount_minor']);
    const unit = int(entry.unit_amount_minor, 1, Number.MAX_SAFE_INTEGER, 'invalid_amount');
    if (unit > cap) refuse('amount_over_cap');
    return {
      description: text(entry.description, 200, true) as string,
      quantity: int(entry.quantity, 1, MAX_QUANTITY, 'invalid_line_items'),
      unit_amount_minor: unit,
    };
  });
  const sum = lines.reduce((total, entry) => total + entry.quantity * entry.unit_amount_minor, 0);
  if (!Number.isSafeInteger(sum) || sum > cap) refuse('amount_over_cap');
  const totalMinor = int(value.total_minor, 1, Number.MAX_SAFE_INTEGER, 'invalid_amount');
  if (totalMinor !== sum) refuse('total_mismatch');
  return {
    operationKey: operationKey(value.operation_key),
    counterpartyName: text(value.counterparty_name, 120, true) as string,
    counterpartyEmail: text(value.counterparty_email, 254, false),
    currency: code,
    lines,
    totalMinor,
    validDays: optionalInt(value.valid_days, 1, 365, 30),
    notes: text(value.notes, 1000, false),
    paymentDestination: text(value.payment_destination, 500, false),
    planDigest: commit ? text(value.plan_digest, 64, true) : null,
  };
}

export interface PaymentArgs {
  readonly operationKey: string;
  readonly quoteId: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly dueDays: number;
  readonly notes: string | null;
  readonly paymentDestination: string | null;
  readonly planDigest: string | null;
}

export function parsePaymentArgs(args: unknown, commit: boolean): PaymentArgs {
  const value = object(args, 'invalid_input');
  onlyKeys(value, commit ? [...PAYMENT_KEYS, 'plan_digest'] : PAYMENT_KEYS);
  const code = currency(value.currency);
  const amountMinor = int(value.amount_minor, 1, Number.MAX_SAFE_INTEGER, 'invalid_amount');
  if (amountMinor > capMinor(code)) refuse('amount_over_cap');
  const quoteId = text(value.quote_id, 64, true) as string;
  if (!DOCUMENT_ID.test(quoteId) || !quoteId.startsWith('bk_q_')) refuse('quote_not_found');
  return {
    operationKey: operationKey(value.operation_key),
    quoteId,
    amountMinor,
    currency: code,
    dueDays: optionalInt(value.due_days, 1, 90, 14),
    notes: text(value.notes, 1000, false),
    paymentDestination: text(value.payment_destination, 500, false),
    planDigest: commit ? text(value.plan_digest, 64, true) : null,
  };
}

export function quotePlan(input: QuoteArgs, profile: BusinessProfile) {
  return {
    app: APP_ID,
    kind: 'quote',
    currency: input.currency,
    currency_exponent: CURRENCY_EXPONENTS[input.currency],
    counterparty_name: input.counterpartyName,
    counterparty_email: input.counterpartyEmail,
    line_items: input.lines.map((entry) => ({ ...entry })),
    total_minor: input.totalMinor,
    valid_days: input.validDays,
    notes: input.notes,
    trading_name: profile.tradingName,
    payment_destination: profile.paymentDestination,
    disclaimer: DISCLAIMER,
  };
}

/** Validates the quote a payment request targets and returns the normalized plan. */
export function paymentPlan(input: PaymentArgs, quote: Row | null, profile: BusinessProfile): Row {
  if (!quote) refuse('quote_not_found');
  if (col(quote, 'created_by_app') !== APP_ID || col(quote, 'doc_kind') !== 'quote') refuse('quote_foreign');
  if (col(quote, 'currency') !== input.currency) refuse('currency_mismatch');
  const quoteTotal = Number(col(quote, 'total_minor'));
  if (!Number.isSafeInteger(quoteTotal) || input.amountMinor > quoteTotal) refuse('amount_exceeds_quote');
  const claimed = col(quote, 'payment_request_id');
  const own = documentId('payment_request', input.operationKey);
  if (typeof claimed === 'string' && claimed.length > 0 && claimed !== own) refuse('quote_already_requested');
  return {
    app: APP_ID,
    kind: 'payment_request',
    quote_id: input.quoteId,
    currency: input.currency,
    currency_exponent: CURRENCY_EXPONENTS[input.currency],
    counterparty_name: col(quote, 'counterparty_name') ?? null,
    counterparty_email: col(quote, 'counterparty_email') ?? null,
    total_minor: input.amountMinor,
    due_days: input.dueDays,
    notes: input.notes,
    trading_name: profile.tradingName,
    payment_destination: profile.paymentDestination,
    disclaimer: DISCLAIMER,
  };
}

function parseLines(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  const parsed = parseJson(value);
  return Array.isArray(parsed) ? parsed : null;
}

/** The caller-facing projection of a record. Reads only; never fed back into a write. */
export function present(row: Row): Row {
  const field = (name: string): unknown => col(row, name) ?? null;
  return {
    id: row.id ?? null,
    doc_number: field('doc_number'),
    doc_kind: field('doc_kind'),
    counterparty_name: field('counterparty_name'),
    counterparty_email: field('counterparty_email'),
    line_items: parseLines(col(row, 'line_items')),
    total_minor: field('total_minor') === null ? null : Number(field('total_minor')),
    currency: field('currency'),
    currency_exponent: field('currency_exponent') === null ? null : Number(field('currency_exponent')),
    trading_name: field('trading_name'),
    payment_destination: field('payment_destination'),
    quote_id: field('quote_id'),
    payment_request_id: field('payment_request_id'),
    issued_at: field('issued_at'),
    valid_through: field('valid_through'),
    disclaimer: field('disclaimer'),
    notes: field('notes'),
  };
}

export function previewResult(kind: DocKind, key: string, plan: Row): Row {
  const id = documentId(kind, key);
  return { plan, plan_digest: planDigest(plan), document_id: id, doc_number: docNumber(id) };
}

interface PreparedPlan<T extends Row = Row> {
  readonly key: string;
  readonly plan: T;
  readonly digest: string;
  readonly claimed: string | null;
  readonly profile: BusinessProfile;
}

export function preparePlan(ctx: CynapContext, kind: 'quote', args: unknown, commit: boolean): Promise<PreparedPlan<ReturnType<typeof quotePlan>>>;
export function preparePlan(ctx: CynapContext, kind: 'payment_request', args: unknown, commit: boolean): Promise<PreparedPlan>;
export async function preparePlan(
  ctx: CynapContext,
  kind: DocKind,
  args: unknown,
  commit: boolean
): Promise<PreparedPlan> {
  if (kind === 'quote') {
    const input = parseQuoteArgs(args, commit);
    const profile = await readBusinessProfile(ctx);
    assertDestination(input.paymentDestination, profile);
    const plan = quotePlan(input, profile);
    const digest = planDigest(plan);
    if (commit && input.planDigest !== digest) refuse('digest_mismatch');
    return { key: input.operationKey, plan, digest, claimed: null, profile };
  }
  const input = parsePaymentArgs(args, commit);
  const profile = await readBusinessProfile(ctx);
  assertDestination(input.paymentDestination, profile);
  const quote = await findById(ctx, input.quoteId);
  const plan = paymentPlan(input, quote, profile);
  const digest = planDigest(plan);
  if (commit && input.planDigest !== digest) refuse('digest_mismatch');
  const claimed = quote ? col(quote, 'payment_request_id') : null;
  return { key: input.operationKey, plan, digest, claimed: typeof claimed === 'string' && claimed ? claimed : null, profile };
}

export function listArgs(args: unknown): { readonly docKind: DocKind | null; readonly limit: number; readonly offset: number } {
  const value = object(args ?? {}, 'invalid_input');
  onlyKeys(value, ['doc_kind', 'limit', 'offset']);
  const kind = value.doc_kind;
  if (kind !== undefined && kind !== 'quote' && kind !== 'payment_request') refuse('invalid_input');
  return {
    docKind: (kind as DocKind | undefined) ?? null,
    limit: optionalInt(value.limit, 1, PAGE_LIMIT, 20),
    offset: optionalInt(value.offset, 0, 10_000, 0),
  };
}

export async function listDocuments(ctx: CynapContext, args: unknown): Promise<Row> {
  const input = listArgs(args);
  const filter: Row = input.docKind ? { created_by_app: APP_ID, doc_kind: input.docKind } : { created_by_app: APP_ID };
  const rows = await findRows(ctx, filter, input.limit, input.offset);
  return { documents: rows.filter((row) => col(row, 'created_by_app') === APP_ID).map(present), limit: input.limit, offset: input.offset };
}

export async function getDocument(ctx: CynapContext, args: unknown): Promise<Row> {
  const value = object(args, 'invalid_input');
  onlyKeys(value, ['document_id']);
  const id = text(value.document_id, 64, true) as string;
  if (!DOCUMENT_ID.test(id)) refuse('document_not_found');
  const row = await findById(ctx, id);
  if (!row || col(row, 'created_by_app') !== APP_ID) refuse('document_not_found');
  return { document: present(row) };
}

/** Logs carry the action, an outcome code and at most one document id. Never input or profile text. */
async function logOutcome(ctx: CynapContext, action: string, outcome: string, documentIdValue: string | null): Promise<void> {
  await ctx.log.info('bookkeeper_outcome', { app: APP_ID, action, outcome, document_id: documentIdValue });
}

export async function runAction(
  ctx: CynapContext,
  actions: Readonly<Record<string, (ctx: CynapContext, args: unknown) => Promise<Row>>>
): Promise<Row> {
  const input = isRow(ctx.input) ? ctx.input : {};
  const action = typeof input.action === 'string' ? input.action : '';
  try {
    const run = Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : undefined;
    if (!run) refuse('unknown_action');
    const result = await run(ctx, input.args);
    const id = typeof result.document_id === 'string' ? result.document_id : null;
    await logOutcome(ctx, action, typeof result.outcome === 'string' ? result.outcome : 'ok', id);
    return result;
  } catch (error) {
    await logOutcome(ctx, action, error instanceof BookkeeperRefusal ? `refused:${error.code}` : 'error', null);
    throw error;
  }
}
// ---- END BOOKKEEPER SHARED CORE ----

type Action = (ctx: CynapContext, args: unknown) => Promise<Row>;
type Cell = string | number | null;

function isoDay(date: Date, plusDays: number): string {
  return new Date(date.getTime() + plusDays * 86_400_000).toISOString().slice(0, 10);
}

function planText(plan: Row, name: string): string | null {
  const value = plan[name];
  return typeof value === 'string' ? value : null;
}

function planNumber(plan: Row, name: string): number {
  const value = plan[name];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) refuse('invalid_plan');
  return value;
}

function rowsAffected(result: unknown): number {
  const count = isRow(result) ? result.rowsAffected : undefined;
  if (typeof count !== 'number' || !Number.isInteger(count)) refuse('write_unconfirmed');
  return count;
}

/** Every column is named explicitly from the plan this run computed; nothing read is spread in. */
function documentRecord(kind: DocKind, key: string, digest: string, plan: Row, now: Date): Readonly<Record<string, Cell>> {
  const id = documentId(kind, key);
  const stamp = now.toISOString();
  const days = planNumber(plan, kind === 'quote' ? 'valid_days' : 'due_days');
  return Object.freeze({
    id,
    name: docNumber(id),
    type: ENTITY,
    created_at: stamp,
    updated_at: stamp,
    doc_number: docNumber(id),
    doc_kind: kind,
    counterparty_name: planText(plan, 'counterparty_name') ?? refuse('invalid_plan'),
    counterparty_email: planText(plan, 'counterparty_email'),
    line_items: kind === 'quote' ? JSON.stringify(plan.line_items) : null,
    total_minor: planNumber(plan, 'total_minor'),
    currency: planText(plan, 'currency') ?? refuse('invalid_plan'),
    currency_exponent: planNumber(plan, 'currency_exponent'),
    trading_name: planText(plan, 'trading_name') ?? refuse('invalid_plan'),
    payment_destination: planText(plan, 'payment_destination') ?? refuse('invalid_plan'),
    quote_id: kind === 'payment_request' ? planText(plan, 'quote_id') : null,
    payment_request_id: null,
    operation_key: key,
    plan_digest: digest,
    issued_at: isoDay(now, 0),
    valid_through: isoDay(now, days),
    disclaimer: DISCLAIMER,
    notes: planText(plan, 'notes'),
    created_by_app: APP_ID,
  });
}

/** Same key and same plan returns the first record; same key and anything else refuses. */
function replayOrRefuse(prior: Row, kind: DocKind, id: string, digest: string): Row {
  if (
    prior.id !== id ||
    col(prior, 'doc_kind') !== kind ||
    col(prior, 'created_by_app') !== APP_ID ||
    col(prior, 'plan_digest') !== digest
  ) {
    refuse('operation_key_conflict');
  }
  return { outcome: 'replayed', document_id: id };
}

/** Schema columns every write names; the CAS claim needs payment_request_id. */
const WRITE_COLUMNS = Object.freeze([
  'doc_number', 'doc_kind', 'counterparty_name', 'counterparty_email', 'line_items', 'total_minor', 'currency',
  'currency_exponent', 'trading_name', 'payment_destination', 'quote_id', 'payment_request_id', 'operation_key',
  'plan_digest', 'issued_at', 'valid_through', 'disclaimer', 'notes', 'created_by_app',
]);

/**
 * The document table comes from the schema registry's route for commercial_document
 * (knowledge_entity_schema), never from a guess. A route to another table or a missing column refuses.
 */
async function resolveDocumentTable(ctx: CynapContext): Promise<string> {
  const raw = await callTool(() => ctx.tools.knowledge.queryData('knowledge_entity_schema', { entity_type: ENTITY }));
  const response = unwrapContext(raw).value;
  const meta = isRow(response) && isRow(response.meta) ? response.meta : null;
  const fields = isRow(response) && Array.isArray(response.rows) ? response.rows.filter(isRow) : [];
  if (!meta || meta.dedicated_table !== TABLE) refuse('not_ready');
  const names = new Set(fields.map((field) => field.name));
  if (!WRITE_COLUMNS.every((name) => names.has(name))) refuse('not_ready');
  return TABLE;
}

/** A fixed synthetic id no operation key can produce in a real Org: no document ever carries it. */
const READY_PROBE_ID = documentId('quote', 'cynap-template-readiness-probe');

/**
 * Candidate-only readiness, called by the committed preview-input.json. No public action names it, and the
 * platform starts an automation that declares actions by hand only inside a candidate Preview. It resolves the write route, looks up the fixed id through it and writes nothing.
 */
async function checkWriteReady(ctx: CynapContext): Promise<Row> {
  await resolveDocumentTable(ctx);
  const rows = await findRows(ctx, { id: READY_PROBE_ID }, 2);
  if (rows.length !== 0) refuse('not_ready');
  return { outcome: 'ready' };
}

async function insertDocument(ctx: CynapContext, record: Readonly<Record<string, Cell>>): Promise<number> {
  const table = await resolveDocumentTable(ctx);
  const columns = Object.keys(record);
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`;
  return rowsAffected(await callTool(() => ctx.tools.knowledge.executeSql(sql, columns.map((name) => record[name] ?? null))));
}

async function commitDocument(ctx: CynapContext, kind: DocKind, key: string, digest: string, record: Readonly<Record<string, Cell>>): Promise<Row> {
  const id = documentId(kind, key);
  const affected = await insertDocument(ctx, record);
  if (affected === 1) return { outcome: 'created', document_id: id };
  if (affected !== 0) refuse('write_unconfirmed');
  const raced = await findByOperationKey(ctx, key);
  if (!raced) refuse('write_not_applied');
  return replayOrRefuse(raced, kind, id, digest);
}

/** CAS claim: the quote takes this payment request only while it holds none (rowsAffected === 1). */
async function claimQuote(ctx: CynapContext, quoteId: string, requestId: string): Promise<void> {
  const table = await resolveDocumentTable(ctx);
  const affected = rowsAffected(
    await callTool(() =>
      ctx.tools.knowledge.executeSql(
        `UPDATE ${table} SET payment_request_id = ?, updated_at = ? WHERE id = ? AND doc_kind = ? AND created_by_app = ? AND payment_request_id IS NULL`,
        [requestId, new Date().toISOString(), quoteId, 'quote', APP_ID]
      )
    )
  );
  if (affected === 1) return;
  const fresh = await findById(ctx, quoteId);
  if (!fresh || col(fresh, 'payment_request_id') !== requestId) refuse('quote_already_requested');
}

async function createQuote(ctx: CynapContext, args: unknown): Promise<Row> {
  const { key, plan, digest } = await preparePlan(ctx, 'quote', args, true);
  const prior = await findByOperationKey(ctx, key);
  if (prior) return replayOrRefuse(prior, 'quote', documentId('quote', key), digest);
  return commitDocument(ctx, 'quote', key, digest, documentRecord('quote', key, digest, plan, new Date()));
}

/**
 * Who is billed and where the money goes are arguments, so the Owner approves them. The quote and the profile stay
 * the source of the record: the arguments are only compared, before anything is written.
 */
async function createPaymentRequest(ctx: CynapContext, args: unknown): Promise<Row> {
  const { counterparty_name, counterparty_email, ...input } = object(args, 'invalid_input');
  const name = text(counterparty_name, 120, true);
  const email = text(counterparty_email, 254, false);
  text(input.payment_destination, 500, true);
  const { key, plan, digest, claimed } = await preparePlan(ctx, 'payment_request', input, true);
  if (name !== planText(plan, 'counterparty_name') || email !== planText(plan, 'counterparty_email')) refuse('counterparty_mismatch');
  const id = documentId('payment_request', key);
  const prior = await findByOperationKey(ctx, key);
  if (prior) return replayOrRefuse(prior, 'payment_request', id, digest);
  // A retry after a half-applied run finds the quote already claimed by this request's own id.
  if (claimed !== id) await claimQuote(ctx, planText(plan, 'quote_id') ?? refuse('invalid_plan'), id);
  return commitDocument(ctx, 'payment_request', key, digest, documentRecord('payment_request', key, digest, plan, new Date()));
}

const WRITE_ACTIONS: Readonly<Record<string, Action>> = Object.freeze({
  create_quote: createQuote,
  create_payment_request: createPaymentRequest,
  check_ready: checkWriteReady,
});

export default async function handler(ctx: CynapContext): Promise<Row> {
  return runAction(ctx, WRITE_ACTIONS);
}
