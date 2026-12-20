// Live-capture and WhyHidden probe-matrix normalization + Lua literal serialization.
//
// Supports:
//  1. Live capture envelopes `{ schemaVersion: 1, context, predicates, apis, events: [...] }`
//  2. Direct WhyHidden `/whh probe export` JSON `{ schemaVersion: 1, addon: "WhyHidden", snapshots: [...] }`

import fs from 'node:fs';

export const CAPTURE_SCHEMA_VERSION = 1;

const DEFAULT_VALUES_BY_TYPE = {
  number: 45000,
  string: 'SecretText',
  boolean: true,
  table: {},
};

function defaultValueForType(typeName) {
  if (typeName && Object.prototype.hasOwnProperty.call(DEFAULT_VALUES_BY_TYPE, typeName)) {
    return DEFAULT_VALUES_BY_TYPE[typeName];
  }
  return 100;
}

/**
 * Convert a WhyHidden probe API entry (`{ status, returns }`) into a simulator API stub spec
 * (`{ returns: [{ value, secret }, ...] }`).
 */
function normalizeApiSpec(spec) {
  if (spec === null || spec === undefined) return null;
  if (typeof spec !== 'object') {
    return { returns: [{ value: spec, secret: false }] };
  }
  // Already in explicit simulator spec shape: `{ value, secret }` or `{ returns: [...] }`
  if (Object.prototype.hasOwnProperty.call(spec, 'value')) {
    return { returns: [{ value: spec.value, secret: spec.secret === true }] };
  }
  if (Array.isArray(spec.returns)) {
    // Handle both simulator shape `{ value, secret }` and WhyHidden shape `{ index, secret, type }`.
    const mapped = spec.returns.map((r) => {
      if (!r || typeof r !== 'object') return { value: r, secret: false };
      if (Object.prototype.hasOwnProperty.call(r, 'value')) {
        return { value: r.value, secret: r.secret === true };
      }
      const isSecret = r.secret === true || spec.status === 'secret';
      const val = r.type === 'nil' && !isSecret ? null : defaultValueForType(r.type);
      return { value: val, secret: isSecret };
    });
    if (mapped.length > 0) return { returns: mapped };
  }
  if (spec.status === 'secret' || spec.anySecret === true) {
    return { returns: [{ value: 100, secret: true }] };
  }
  if (spec.status === 'plain') {
    return { returns: [{ value: 100, secret: false }] };
  }
  return null;
}

function normalizeApiMap(apis) {
  const out = {};
  if (!apis || typeof apis !== 'object') return out;
  for (const [name, spec] of Object.entries(apis)) {
    const norm = normalizeApiSpec(spec);
    if (norm) out[name] = norm;
  }
  return out;
}

/**
 * Validate and normalize a capture or WhyHidden probe export payload into the shape
 * consumed by `event-injector.lua` (`sim_replay_capture`).
 */
export function normalizeCapture(raw, label = '<capture>') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`capture ${label} must be a JSON object`);
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== CAPTURE_SCHEMA_VERSION) {
    throw new Error(
      `capture ${label} has unsupported schemaVersion ${raw.schemaVersion} (expected ${CAPTURE_SCHEMA_VERSION})`
    );
  }

  // Merge context, predicates, and APIs from optional WhyHidden `snapshots` or `probe`.
  const snapshots = [];
  if (Array.isArray(raw.snapshots)) snapshots.push(...raw.snapshots);
  if (raw.probe && typeof raw.probe === 'object') {
    if (Array.isArray(raw.probe.snapshots)) snapshots.push(...raw.probe.snapshots);
    else snapshots.push(raw.probe);
  }

  let context = {};
  const predicates = {};
  const apis = {};

  for (const snap of snapshots) {
    if (!snap || typeof snap !== 'object') continue;
    if (snap.context && typeof snap.context === 'object') {
      context = { ...context, ...snap.context };
    }
    if (snap.predicates && typeof snap.predicates === 'object') {
      Object.assign(predicates, snap.predicates);
    }
    if (snap.apis && typeof snap.apis === 'object') {
      Object.assign(apis, normalizeApiMap(snap.apis));
    }
  }

  if (raw.context && typeof raw.context === 'object') {
    context = { ...context, ...raw.context };
  }
  if (raw.predicates && typeof raw.predicates === 'object') {
    Object.assign(predicates, raw.predicates);
  }
  if (raw.apis && typeof raw.apis === 'object') {
    Object.assign(apis, normalizeApiMap(raw.apis));
  }

  const events = Array.isArray(raw.events)
    ? raw.events
        .filter((e) => e && typeof e === 'object' && typeof e.event === 'string' && e.event.length > 0)
        .map((e) => ({
          event: e.event,
          args: Array.isArray(e.args) ? e.args : [],
          combatText: e.combatText && typeof e.combatText === 'object' ? { ...e.combatText } : null,
          apis: e.apis && typeof e.apis === 'object' ? normalizeApiMap(e.apis) : null,
          secretFields: Array.isArray(e.secretFields) ? [...e.secretFields] : [],
          ticks: typeof e.ticks === 'number' && e.ticks > 0 ? Math.floor(e.ticks) : 0,
        }))
    : [];

  return {
    schemaVersion: CAPTURE_SCHEMA_VERSION,
    context,
    predicates,
    apis,
    events,
  };
}

/** Load and normalize a capture JSON file from disk. */
export function loadCaptureFile(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read capture file ${filePath}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`capture file ${filePath} is not valid JSON: ${err.message}`);
  }
  return normalizeCapture(parsed, filePath);
}

/** Escape a JS string as a safe Lua double-quoted string literal. */
function luaString(str) {
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const ch = str[i];
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 32 || code === 127) out += `\\${String(code).padStart(3, '0')}`;
    else out += ch;
  }
  return out + '"';
}

/** Serialize any JSON-compatible JS value into a valid Lua table/value literal. */
export function toLuaLiteral(val) {
  if (val === null || val === undefined) return 'nil';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'nil';
  if (typeof val === 'string') return luaString(val);
  if (Array.isArray(val)) {
    // Preserve sparse/nil slots by emitting explicit `[i]=...` when nulls exist.
    const hasNull = val.some((v) => v === null || v === undefined);
    if (hasNull) {
      const entries = [];
      val.forEach((v, idx) => {
        if (v !== null && v !== undefined) entries.push(`[${idx + 1}]=${toLuaLiteral(v)}`);
      });
      entries.push(`n=${val.length}`);
      return `{${entries.join(',')}}`;
    }
    return `{${val.map(toLuaLiteral).join(',')}}`;
  }
  if (typeof val === 'object') {
    const parts = [];
    for (const [k, v] of Object.entries(val)) {
      if (v === undefined) continue;
      parts.push(`[${luaString(k)}]=${toLuaLiteral(v)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return 'nil';
}
