# Changelog

## 0.6.0 - 2026-12-20

- Add live-capture event and probe-matrix replay (`--capture <json>`, `capture.mjs`, and `sim_apply_probe` / `sim_replay_capture` in `event-injector.lua`), accepting both live event+probe captures (`schemaVersion: 1`) and direct `whyhidden` `/whh probe export` snapshots.
- Add deterministic field-level secret-flip differential fuzzer (`--fuzz [--seed N] [--cases K] [--out repro.json]`, `fuzz.mjs`) with a standalone zero-dependency 1-minimal `ddmin` shrinker (`ddmin.mjs`).
- Extend `SimSecret` metatable traps in `strict-stubs.lua` (`__lt`, `__le`, `__len`, `__call`, `__index`, `__newindex`) and export reusable `runSimulation()` from `wow-addon-sim.mjs`.
- Add unit, replay, and fuzzer tests (`test/capture-replay-and-fuzz.test.mjs`) wired into `npm test` and CI.
