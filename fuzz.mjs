// Field-level secret-flip differential fuzzer + 2-stage ddmin shrinker.
//
// Flips candidate event arguments, combat-text fields, and API returns between
// plain and SimSecret values, compares each run against the all-plain baseline
// to isolate genuine secret-induced crashes/taint violations, and shrinks any
// failing witness to a 1-minimal (events + flipped fields) reproducer capture.

import { ddmin } from './ddmin.mjs';
import { CAPTURE_SCHEMA_VERSION, normalizeCapture } from './capture.mjs';

/** Deterministic Mulberry32 PRNG. */
export function createRng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Default candidate event stream used when `--fuzz` is run without `--capture`. */
export function defaultFuzzCapture() {
  return normalizeCapture({
    schemaVersion: CAPTURE_SCHEMA_VERSION,
    context: {
      instanceType: 'arena',
      instanceName: 'Nagrand Arena',
      inCombat: true,
      hasSecretRestrictions: true,
      unitToken: 'target',
    },
    predicates: {
      HasSecretRestrictions: true,
      ShouldUnitIdentityBeSecret: true,
      ShouldUnitHealthMaxBeSecret: true,
      ShouldUnitPowerBeSecret: true,
      ShouldUnitSpellCastingBeSecret: true,
      ShouldAurasBeSecret: true,
    },
    events: [
      {
        event: 'COMBAT_TEXT_UPDATE',
        args: ['SPELL_DAMAGE'],
        combatText: { data: 4912, a2: null, a3: null },
      },
      {
        event: 'COMBAT_TEXT_UPDATE',
        args: ['HEAL'],
        combatText: { data: 1208, a2: null, a3: null },
      },
      {
        event: 'COMBAT_TEXT_UPDATE',
        args: ['ABSORB'],
        combatText: { data: 450, a2: 120, a3: null },
      },
      {
        event: 'UNIT_HEALTH',
        args: ['target'],
        apis: {
          UnitHealth: { value: 45000, secret: false },
          UnitHealthMax: { value: 85000, secret: false },
        },
      },
      {
        event: 'UNIT_POWER_UPDATE',
        args: ['target', 'MANA'],
        apis: {
          UnitPower: { value: 30000, secret: false },
          UnitPowerMax: { value: 40000, secret: false },
        },
      },
      {
        event: 'PLAYER_TARGET_CHANGED',
        args: [],
        apis: {
          UnitName: { value: 'Bogbeast', secret: false },
          UnitGUID: { value: 'Creature-0-1-2-3-4-0000000001', secret: false },
        },
      },
      {
        event: 'UNIT_AURA',
        args: ['target'],
      },
    ],
  });
}

/** Enumerate every individually flippable field in a normalized capture. */
export function extractCandidateFlips(capture) {
  const flips = [];

  for (const [apiName, spec] of Object.entries(capture.apis || {})) {
    if (!spec || !Array.isArray(spec.returns)) continue;
    spec.returns.forEach((ret, retIndex) => {
      if (ret && ret.value !== null && ret.value !== undefined) {
        flips.push({
          key: `global:api:${apiName}:${retIndex}`,
          eventIndex: -1,
          kind: 'globalApi',
          apiName,
          retIndex,
          field: `apis.${apiName}[${retIndex + 1}]`,
        });
      }
    });
  }

  (capture.events || []).forEach((ev, eventIndex) => {
    (ev.args || []).forEach((val, argIndex) => {
      if (val !== null && val !== undefined) {
        flips.push({
          key: `ev:${eventIndex}:arg:${argIndex}`,
          eventIndex,
          kind: 'arg',
          argIndex,
          field: `args.${argIndex + 1}`,
          event: ev.event,
        });
      }
    });

    if (ev.combatText && typeof ev.combatText === 'object') {
      for (const slot of ['data', 'a2', 'a3']) {
        if (ev.combatText[slot] !== null && ev.combatText[slot] !== undefined) {
          flips.push({
            key: `ev:${eventIndex}:ct:${slot}`,
            eventIndex,
            kind: 'combatText',
            slot,
            field: `combatText.${slot}`,
            event: ev.event,
          });
        }
      }
    }

    if (ev.apis && typeof ev.apis === 'object') {
      for (const [apiName, spec] of Object.entries(ev.apis)) {
        if (!spec || !Array.isArray(spec.returns)) continue;
        spec.returns.forEach((ret, retIndex) => {
          if (ret && ret.value !== null && ret.value !== undefined) {
            flips.push({
              key: `ev:${eventIndex}:api:${apiName}:${retIndex}`,
              eventIndex,
              kind: 'api',
              apiName,
              retIndex,
              field: `apis.${apiName}[${retIndex + 1}]`,
              event: ev.event,
            });
          }
        });
      }
    }
  });

  return flips;
}

/**
 * Materialize a concrete capture containing only `eventIndices` with exactly the
 * fields in `flipKeySet` marked secret (and all other fields explicitly plain).
 */
export function materializeCapture(baseCapture, eventIndices, flipKeySet) {
  const apis = {};
  for (const [apiName, spec] of Object.entries(baseCapture.apis || {})) {
    if (!spec || !Array.isArray(spec.returns)) continue;
    apis[apiName] = {
      returns: spec.returns.map((ret, retIndex) => ({
        value: ret.value,
        secret: flipKeySet.has(`global:api:${apiName}:${retIndex}`),
      })),
    };
  }

  const events = [];
  for (const eventIndex of eventIndices) {
    const src = baseCapture.events[eventIndex];
    if (!src) continue;
    const secretFields = [];

    (src.args || []).forEach((_, argIndex) => {
      if (flipKeySet.has(`ev:${eventIndex}:arg:${argIndex}`)) {
        secretFields.push(`args.${argIndex + 1}`);
      }
    });

    if (src.combatText) {
      for (const slot of ['data', 'a2', 'a3']) {
        if (flipKeySet.has(`ev:${eventIndex}:ct:${slot}`)) {
          secretFields.push(`combatText.${slot}`);
        }
      }
    }

    let evApis = null;
    if (src.apis && typeof src.apis === 'object') {
      evApis = {};
      for (const [apiName, spec] of Object.entries(src.apis)) {
        if (!spec || !Array.isArray(spec.returns)) continue;
        evApis[apiName] = {
          returns: spec.returns.map((ret, retIndex) => ({
            value: ret.value,
            secret: flipKeySet.has(`ev:${eventIndex}:api:${apiName}:${retIndex}`),
          })),
        };
      }
    }

    events.push({
      event: src.event,
      args: [...(src.args || [])],
      ...(src.combatText ? { combatText: { ...src.combatText } } : {}),
      ...(evApis ? { apis: evApis } : {}),
      ...(secretFields.length ? { secretFields } : {}),
      ...(src.ticks ? { ticks: src.ticks } : {}),
    });
  }

  return {
    schemaVersion: CAPTURE_SCHEMA_VERSION,
    context: { ...(baseCapture.context || {}) },
    predicates: { ...(baseCapture.predicates || {}) },
    ...(Object.keys(apis).length ? { apis } : {}),
    events,
  };
}

/** Normalize a Lua error message to its first diagnostic line for differential comparison. */
export function normalizeError(err) {
  const firstLine = String(err || '').split('\n')[0].trim();
  return firstLine.replace(/0x[0-9a-fA-F]+/g, '0xADDR');
}

/**
 * Run the field-level secret-flip differential fuzzer + 2-stage ddmin shrinker.
 *
 * @param {object} options
 * @param {(capture: object) => { errors: string[] }} options.execute  runs one isolated sim with a capture
 * @param {object} [options.capture]  normalized capture (defaults to defaultFuzzCapture())
 * @param {number} [options.seed=1]
 * @param {number} [options.cases=32]
 */
export function fuzzSecretFlips({ execute, capture, seed = 1, cases = 32 }) {
  const baseCapture = capture ? normalizeCapture(capture) : defaultFuzzCapture();
  const allEventIndices = baseCapture.events.map((_, idx) => idx);
  const candidates = extractCandidateFlips(baseCapture);

  // Differential baseline: every candidate field plain.
  const baselineRun = execute(materializeCapture(baseCapture, allEventIndices, new Set()));
  const baselineSet = new Set((baselineRun.errors || []).map(normalizeError));

  function newSecretErrors(eventIndices, flipKeySet) {
    const res = execute(materializeCapture(baseCapture, eventIndices, flipKeySet));
    const errs = (res.errors || []).filter((e) => !baselineSet.has(normalizeError(e)));
    return errs;
  }

  if (candidates.length === 0) {
    return {
      found: false,
      seed,
      trialsRun: 0,
      candidateFields: 0,
      baselineErrors: baselineRun.errors || [],
    };
  }

  const rng = createRng(seed);
  const triedMasks = new Set();
  const trialPlans = [];

  // Plan 0: all candidate fields flipped secret.
  trialPlans.push({
    events: allEventIndices,
    flips: candidates,
  });

  // Plan 1..M: deterministic single-field flips (ordered via seeded shuffle) so bugs
  // masked when another field is also secret (e.g. guarded type + unguarded amount) are caught.
  const shuffled = [...candidates];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  for (const c of shuffled) {
    trialPlans.push({ events: allEventIndices, flips: [c] });
  }

  // Remaining plans: seeded random subsets across varied flip densities.
  const densities = [0.2, 0.4, 0.65, 0.85];
  let safety = 0;
  while (trialPlans.length < Math.max(cases, 1) + 1 && safety < cases * 6) {
    safety += 1;
    const density = densities[Math.floor(rng() * densities.length)];
    const chosen = candidates.filter(() => rng() < density);
    if (chosen.length === 0) {
      chosen.push(candidates[Math.floor(rng() * candidates.length)]);
    }
    trialPlans.push({ events: allEventIndices, flips: chosen });
  }

  let trialsRun = 0;
  let witness = null;

  for (const plan of trialPlans) {
    if (trialsRun >= Math.max(cases, 1)) break;
    const keySet = new Set(plan.flips.map((f) => f.key));
    const sig = [...keySet].sort().join('|');
    if (triedMasks.has(sig)) continue;
    triedMasks.add(sig);

    trialsRun += 1;
    const errs = newSecretErrors(plan.events, keySet);
    if (errs.length > 0) {
      witness = { events: plan.events, flips: plan.flips, errors: errs };
      break;
    }
  }

  if (!witness) {
    return {
      found: false,
      seed,
      trialsRun,
      candidateFields: candidates.length,
      baselineErrors: baselineRun.errors || [],
    };
  }

  // Stage 1: ddmin shrink over event indices.
  const witnessKeySet = new Set(witness.flips.map((f) => f.key));
  const eventShrink = ddmin(
    witness.events,
    (subsetEvents) => newSecretErrors(subsetEvents, witnessKeySet).length > 0,
    { keyOf: (idx) => String(idx) }
  );
  const minimalEventSet = new Set(eventShrink.minimal);

  // Stage 2: ddmin shrink over flipped fields belonging to the minimal events (or global APIs).
  const relevantFlips = witness.flips.filter((f) => f.eventIndex === -1 || minimalEventSet.has(f.eventIndex));
  const flipShrink = ddmin(
    relevantFlips,
    (subsetFlips) => {
      if (subsetFlips.length === 0) return false;
      const ks = new Set(subsetFlips.map((f) => f.key));
      return newSecretErrors(eventShrink.minimal, ks).length > 0;
    },
    { keyOf: (f) => f.key }
  );

  const minimalKeySet = new Set(flipShrink.minimal.map((f) => f.key));
  const reproducer = materializeCapture(baseCapture, eventShrink.minimal, minimalKeySet);
  const minimalErrors = newSecretErrors(eventShrink.minimal, minimalKeySet);

  return {
    found: true,
    seed,
    trialsRun,
    candidateFields: candidates.length,
    baselineErrors: baselineRun.errors || [],
    witnessEvents: witness.events.length,
    witnessFlips: witness.flips.length,
    minimalEvents: eventShrink.minimal.length,
    minimalFlips: flipShrink.minimal.map((f) => ({
      eventIndex: f.eventIndex,
      event: f.event ?? null,
      field: f.field,
    })),
    minimalErrors,
    shrinkEvaluations: eventShrink.evaluations + flipShrink.evaluations,
    reproducer,
  };
}
