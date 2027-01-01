# Changelog

## 0.7.0 - 2027-01-01

- Add strict `Enum.LuaCurveType`, `CreateColor`, `C_CurveUtil` (`CreateColorCurve`, `CreateCurve`, `EvaluateColorFromBoolean`, `EvaluateColorValueFromBoolean`, `EvaluateGameCurve`), and `LuaColorCurveObject` / `LuaCurveObject` stubs to `strict-stubs.lua` with sorted Step and Linear interpolation. Enforce `AllowedWhenUntainted` on curve mutation and evaluation APIs and `AllowedWhenTainted` on boolean evaluators (explicit `if` unwrapping so `SimSecret.mark(false)` selects `onFalse`).
- Remove Midnight-removed `OnTooltipSetItem` and `OnTooltipSetSpell` scripts from `VALID_SCRIPTS.GameTooltip` in `strict-stubs.lua`, keeping only `OnTooltipCleared`, `OnTooltipAddMoney`, and `OnTooltipSetDefaultAnchor`.
- Repair `wow-addon-release.mjs` Gate 2 to resolve `../wow-secret-lint/dist/bin/wow-secret-lint.js` ahead of legacy `bin/wow-secret-lint.mjs`, gate on process exit status via `spawnSync` instead of substring matching on `'error'`, guard CLI execution behind `isMain`, and run Gate 3 with `--strict`.
- Replace 13 UTF-8 mojibake sequences across 12 lines in `strict-stubs.lua` with ASCII hyphens, update stale `SimSecret` comments, replace the contradictory `tonumber(hp)` guidance in `README.md` with an `issecretvalue` guard, and document `C_CurveUtil` and `GameTooltip` strict contracts.
- Upgrade `.github/workflows/ci.yml` actions to `actions/checkout@v5` and `actions/setup-node@v5`.
- Add regression tests in `test/capture-replay-and-fuzz.test.mjs` for `C_CurveUtil` contracts, removed `GameTooltip` scripts, and `wow-addon-release.mjs` linter resolution and exit-code gating.

## 0.6.0 - 2026-12-20

- Add live-capture event and probe-matrix replay (`--capture <json>`, `capture.mjs`, and `sim_apply_probe` / `sim_replay_capture` in `event-injector.lua`), accepting both live event+probe captures (`schemaVersion: 1`) and direct `whyhidden` `/whh probe export` snapshots.
- Add deterministic field-level secret-flip differential fuzzer (`--fuzz [--seed N] [--cases K] [--out repro.json]`, `fuzz.mjs`) with a standalone zero-dependency 1-minimal `ddmin` shrinker (`ddmin.mjs`).
- Extend `SimSecret` metatable traps in `strict-stubs.lua` (`__lt`, `__le`, `__len`, `__call`, `__index`, `__newindex`) and export reusable `runSimulation()` from `wow-addon-sim.mjs`.
- Add unit, replay, and fuzzer tests (`test/capture-replay-and-fuzz.test.mjs`) wired into `npm test` and CI.
