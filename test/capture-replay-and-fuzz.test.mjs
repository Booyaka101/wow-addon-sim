// Tests for ddmin shrinker, live-capture replay (--capture), and secret-flip differential fuzzer (--fuzz).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ddmin } from '../ddmin.mjs';
import { normalizeCapture, toLuaLiteral } from '../capture.mjs';
import { fuzzSecretFlips } from '../fuzz.mjs';
import { runSimulation } from '../wow-addon-sim.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SIM_BIN = path.join(ROOT, 'wow-addon-sim.mjs');

function makeTempAddon(files, tocName = 'TestAddon.toc') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'was-test-'));
  const luaNames = Object.keys(files);
  const toc = `## Interface: 120107\n## Title: TestAddon\n## Version: 0.1.0\n\n${luaNames.join('\n')}\n`;
  fs.writeFileSync(path.join(dir, tocName), toc, 'utf8');
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

test('ddmin shrinks to a 1-minimal fixpoint', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  // Failure requires both 'd' and 'h'.
  const res = ddmin(items, (sub) => sub.includes('d') && sub.includes('h'));
  assert.equal(res.verified, true);
  assert.deepEqual(res.minimal, ['d', 'h']);
  assert.ok(res.evaluations > 0);
});

test('ddmin returns verified=false if full input does not fail', () => {
  const res = ddmin([1, 2, 3], () => false);
  assert.equal(res.verified, false);
  assert.deepEqual(res.minimal, [1, 2, 3]);
});

test('capture normalization handles direct WhyHidden probe export JSON and toLuaLiteral escapes strings', () => {
  const whyHiddenExport = {
    schemaVersion: 1,
    addon: 'WhyHidden',
    snapshots: [
      {
        timestamp: 1734700000,
        clientBuild: { version: '12.1.7', build: '71423', interface: 120107 },
        context: {
          instanceType: 'arena',
          instanceName: 'Nagrand "Arena"',
          inCombat: true,
          hasSecretRestrictions: true,
          unitToken: 'target',
        },
        predicates: { HasSecretRestrictions: true, ShouldAurasBeSecret: true },
        apis: {
          UnitHealth: { status: 'secret', anySecret: true, returns: [{ index: 1, secret: true, type: 'number' }] },
          UnitInRange: {
            status: 'plain',
            anySecret: false,
            returns: [
              { index: 1, secret: false, type: 'boolean' },
              { index: 2, secret: false, type: 'boolean' },
            ],
          },
        },
      },
    ],
  };

  const norm = normalizeCapture(whyHiddenExport);
  assert.equal(norm.context.instanceType, 'arena');
  assert.equal(norm.predicates.ShouldAurasBeSecret, true);
  assert.equal(norm.apis.UnitHealth.returns[0].secret, true);
  assert.equal(norm.apis.UnitInRange.returns[0].secret, false);
  assert.match(toLuaLiteral(norm.context.instanceName), /Nagrand \\"Arena\\"/);
});

test('--capture replays recorded event and probe payloads and catches secret arithmetic crash', () => {
  const dir = makeTempAddon({
    'Main.lua': [
      'local f = CreateFrame("Frame")',
      'f:RegisterEvent("COMBAT_TEXT_UPDATE")',
      'f:SetScript("OnEvent", function(self, event, mtype)',
      '  if event == "COMBAT_TEXT_UPDATE" then',
      '    local amount = C_CombatText.GetCurrentEventInfo()',
      '    if amount ~= nil then',
      '      local doubled = amount + 1',
      '      print("amount=" .. tostring(doubled))',
      '    end',
      '  end',
      'end)',
    ].join('\n'),
  });

  try {
    const plainCapture = {
      schemaVersion: 1,
      context: { instanceType: 'arena', inCombat: true, hasSecretRestrictions: true },
      events: [
        { event: 'COMBAT_TEXT_UPDATE', args: ['SPELL_DAMAGE'], combatText: { data: 4912 } },
      ],
    };
    const plainRes = runSimulation({ addonDir: dir, strictMode: true, capture: plainCapture, quiet: true });
    assert.equal(plainRes.hadErrors, false, `plain capture should pass: ${plainRes.errors.join('; ')}`);
    assert.equal(plainRes.captureEventsFired, 1);

    const secretCapture = {
      ...plainCapture,
      events: [
        {
          event: 'COMBAT_TEXT_UPDATE',
          args: ['SPELL_DAMAGE'],
          combatText: { data: 4912 },
          secretFields: ['combatText.data'],
        },
      ],
    };
    const secretRes = runSimulation({ addonDir: dir, strictMode: true, capture: secretCapture, quiet: true });
    assert.equal(secretRes.hadErrors, true);
    assert.ok(
      secretRes.errors.some((e) => e.includes('arithmetic on a secret value')),
      `expected secret arithmetic error, got: ${secretRes.errors.join('; ')}`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('secret-flip differential fuzzer detects a masked conditional secret bug and shrinks to minimal event+field', () => {
  // This addon guards args[1] (mtype) and skips if secret, then compares combatText.a2
  // ONLY on ABSORB events. An all-secret run would take the early return on mtype and miss it!
  const dir = makeTempAddon({
    'MaskedBug.lua': [
      'local f = CreateFrame("Frame")',
      'f:RegisterEvent("COMBAT_TEXT_UPDATE")',
      'f:RegisterEvent("UNIT_HEALTH")',
      'f:SetScript("OnEvent", function(self, event, arg1)',
      '  if event == "COMBAT_TEXT_UPDATE" then',
      '    if issecretvalue(arg1) then return end',
      '    if arg1 == "ABSORB" then',
      '      local data, a2 = C_CombatText.GetCurrentEventInfo()',
      '      if a2 ~= nil and a2 > 10 then',
      '        print("big absorb")',
      '      end',
      '    end',
      '  end',
      'end)',
    ].join('\n'),
  });

  try {
    const capture = {
      schemaVersion: 1,
      context: { instanceType: 'arena', inCombat: true, hasSecretRestrictions: true },
      events: [
        { event: 'UNIT_HEALTH', args: ['target'], apis: { UnitHealth: { value: 45000, secret: false } } },
        { event: 'COMBAT_TEXT_UPDATE', args: ['SPELL_DAMAGE'], combatText: { data: 4912 } },
        { event: 'COMBAT_TEXT_UPDATE', args: ['ABSORB'], combatText: { data: 450, a2: 120 } },
        { event: 'COMBAT_TEXT_UPDATE', args: ['HEAL'], combatText: { data: 1208 } },
      ],
    };

    const fuzz1 = fuzzSecretFlips({
      capture,
      seed: 42,
      cases: 24,
      execute: (cap) => runSimulation({ addonDir: dir, strictMode: true, capture: cap, quiet: true }),
    });
    const fuzz2 = fuzzSecretFlips({
      capture,
      seed: 42,
      cases: 24,
      execute: (cap) => runSimulation({ addonDir: dir, strictMode: true, capture: cap, quiet: true }),
    });

    assert.equal(fuzz1.found, true, 'fuzzer should discover the masked ABSORB a2 secret bug');
    assert.equal(fuzz1.minimalEvents, 1, `should shrink 4 events down to 1, got ${fuzz1.minimalEvents}`);
    assert.equal(fuzz1.minimalFlips.length, 1, `should shrink to 1 flipped field, got ${fuzz1.minimalFlips.length}`);
    assert.equal(fuzz1.minimalFlips[0].event, 'COMBAT_TEXT_UPDATE');
    assert.equal(fuzz1.minimalFlips[0].field, 'combatText.a2');
    assert.ok(fuzz1.minimalErrors.some((e) => e.includes('compare a secret value')));

    // Deterministic on --seed
    assert.deepEqual(fuzz1.reproducer, fuzz2.reproducer);

    // Replaying the minimized reproducer reproduces the exact crash cleanly!
    const reproRes = runSimulation({ addonDir: dir, strictMode: true, capture: fuzz1.reproducer, quiet: true });
    assert.equal(reproRes.hadErrors, true);
    assert.ok(reproRes.errors.some((e) => e.includes('compare a secret value')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --fuzz --out writes a replayable minimal reproducer and exits 1; guarded addon exits 0', () => {
  const buggyDir = makeTempAddon({
    'Buggy.lua': [
      'local f = CreateFrame("Frame")',
      'f:RegisterEvent("UNIT_HEALTH")',
      'f:SetScript("OnEvent", function(self, event, unit)',
      '  local hp = UnitHealth(unit or "target")',
      '  if hp ~= nil then local x = hp + 1 end',
      'end)',
    ].join('\n'),
  });
  const cleanDir = makeTempAddon({
    'Guarded.lua': [
      'local f = CreateFrame("Frame")',
      'f:RegisterEvent("UNIT_HEALTH")',
      'f:SetScript("OnEvent", function(self, event, unit)',
      '  local hp = UnitHealth(unit or "target")',
      '  if hp ~= nil and not issecretvalue(hp) then local x = hp + 1 end',
      'end)',
    ].join('\n'),
  });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'was-repro-'));
  const reproPath = path.join(outDir, 'repro.json');

  try {
    const fuzzBuggy = spawnSync(
      process.execPath,
      [SIM_BIN, buggyDir, '--fuzz', '--seed', '7', '--cases', '16', '--out', reproPath],
      { encoding: 'utf8' }
    );
    assert.equal(fuzzBuggy.status, 1, `expected exit 1 on buggy addon, got ${fuzzBuggy.status}\n${fuzzBuggy.stdout}\n${fuzzBuggy.stderr}`);
    assert.ok(fs.existsSync(reproPath), 'reproducer file not written');

    const reproJson = JSON.parse(fs.readFileSync(reproPath, 'utf8'));
    assert.equal(reproJson.events.length, 1);
    assert.equal(reproJson.events[0].event, 'UNIT_HEALTH');

    // Replay written reproducer via --capture --strict
    const replay = spawnSync(process.execPath, [SIM_BIN, buggyDir, '--strict', '--capture', reproPath], {
      encoding: 'utf8',
    });
    assert.equal(replay.status, 1, 'replaying reproducer via --capture should fail');
    assert.match(replay.stderr, /arithmetic on a secret value/);

    // Guarded addon passes --fuzz with exit 0
    const fuzzClean = spawnSync(
      process.execPath,
      [SIM_BIN, cleanDir, '--fuzz', '--seed', '7', '--cases', '16'],
      { encoding: 'utf8' }
    );
    assert.equal(fuzzClean.status, 0, `expected exit 0 on guarded addon, got ${fuzzClean.status}\n${fuzzClean.stdout}\n${fuzzClean.stderr}`);
  } finally {
    fs.rmSync(buggyDir, { recursive: true, force: true });
    fs.rmSync(cleanDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
