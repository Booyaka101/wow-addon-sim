<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.svg">
  <img alt="wow-addon-sim: Headless WoW addon simulator with real client stubs, capture replay, and secret-flip fuzzing." src=".github/assets/banner-dark.svg" width="100%">
</picture>

<p align="center">
  <a href="#quick-start"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-1-dark.svg"><source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-1-light.svg"><img alt="Quick Start" src=".github/assets/btn-1-dark.svg" height="34"></picture></a>
  &nbsp;
  <a href="https://github.com/Booyaka101/wow-addon-sim/releases/tag/v0.7.0"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-2-dark.svg"><source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-2-light.svg"><img alt="Release v0.7.0" src=".github/assets/btn-2-dark.svg" height="34"></picture></a>
  &nbsp;
  <a href="#scenarios"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-3-dark.svg"><source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-3-light.svg"><img alt="Scenarios" src=".github/assets/btn-3-dark.svg" height="34"></picture></a>
</p>

<p align="center">
  <a href="https://github.com/Booyaka101/wow-addon-sim/releases/tag/v0.7.0"><img alt="Release" src="https://img.shields.io/badge/release-v0.7.0-c24d2c?style=flat-square&labelColor=181816"></a>
  <a href="https://github.com/Booyaka101/wow-addon-sim/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Booyaka101/wow-addon-sim/ci.yml?branch=main&style=flat-square&label=CI&labelColor=181816&color=1f6f4a"></a>
  <a href="#telemetry"><img alt="Client stubs" src="https://img.shields.io/badge/stubs-5%2C997%20globals-1f6f4a?style=flat-square&labelColor=181816"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-5c5a54?style=flat-square&labelColor=181816"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a>&nbsp;&middot;&nbsp;<a href="#pipeline">Pipeline</a>&nbsp;&middot;&nbsp;<a href="#scenarios">Scenarios</a>&nbsp;&middot;&nbsp;<a href="#telemetry">Telemetry</a>&nbsp;&middot;&nbsp;<a href="#reference">Reference</a>
</p>

Everything you need to build, test, and ship WoW addons for the Forever and Midnight clients, without opening the game. Load any addon headlessly under a real Lua VM (`fengari`), fire lifecycle and gameplay scenarios against first-party client stubs, replay live capture JSON, and fuzz for secret-value crashes with automatic `ddmin` shrinking.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/demo-light.svg">
  <img alt="wow-addon-sim terminal replay on template addon" src=".github/assets/demo-dark.svg" width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Quick Start

| Tool | What it does |
|---|---|
| **[wow-secret-lint](https://github.com/Booyaka101/wow-secret-lint)** | Static analysis: which calls go dark under the secret-value API |
| **wow-addon-sim** | Runtime simulation: load any addon headlessly, fire events, catch errors |
| **wow-addon-release** | One command from code to CurseForge: test → bump → zip → tag → release |

```bash
# Install dependencies (Node 20+ / fengari)
npm install

# Run the unit, capture-replay, and fuzzer test suite
npm test

# Test any addon
node wow-addon-sim/wow-addon-sim.mjs path/to/YourAddon

# Test with a combat scenario
node wow-addon-sim/wow-addon-sim.mjs path/to/YourAddon --scenario combat

# Replay a live capture or WhyHidden /whh probe export JSON
node wow-addon-sim/wow-addon-sim.mjs path/to/YourAddon --strict --capture capture.json

# Run the field-level secret-flip differential fuzzer + ddmin shrinker
node wow-addon-sim/wow-addon-sim.mjs path/to/YourAddon --fuzz --seed 42 --cases 32 --out repro.json

# Release (dry run first, always)
node wow-addon-sim/wow-addon-release.mjs path/to/YourAddon --dry
node wow-addon-sim/wow-addon-release.mjs path/to/YourAddon --patch
```

From inside the repository checkout, invoke `node wow-addon-sim.mjs template --strict --scenario login` directly.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Pipeline

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/pipeline-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/pipeline-light.svg">
  <img alt="wow-addon-sim architecture pipeline" src=".github/assets/pipeline-dark.svg" width="100%">
</picture>

### The Quality Stack

```text
Layer 1: Syntax       -> luaparse rejects malformed Lua
Layer 2: Static       -> wow-secret-lint: secret-value risks, removed APIs, flavour gates
Layer 3: Unit         -> fengari harnesses: assertions under a real Lua VM
Layer 4: Simulation   -> wow-addon-sim: full lifecycle + scenarios under real API stubs
Layer 5: Integration  -> CI cross-checks: sim runs against sibling repos
Layer 6: Distribution -> GitHub releases with provenance + CurseForge moderation
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Scenarios

`wow-addon-sim` ships with 9 named event sequences and 3 data-rich scenarios that simulate real gameplay. Chain them with `--scenario combat,arena,logout` or pass comma-separated raw event names.

| Scenario | Events / behavior |
|---|---|
| `login` | Standard lifecycle (`ADDON_LOADED` → `PLAYER_LOGIN` → `PLAYER_ENTERING_WORLD`) |
| `combat` | Enter combat, take damage, power changes |
| `arena` | Zone change into an arena, combat starts |
| `target` | Target and mouseover changes |
| `zone` | Zone transitions |
| `group` | Party formation and unit updates |
| `logout` | Full lifecycle then logout |
| `secrets` | Feeds marked secret payloads through `COMBAT_TEXT_UPDATE` |
| `ah` | Auction house scan and browse sweep (`AH_SCAN`, `BROWSE_SWEEP`) |

Data-rich scenarios (`combat_burst`, `arena_restricted`, `raid_healing`) drive `event-injector.lua` helpers to inject units, restriction predicates, and multi-event combat/heal sequences.

### Catching Secret-Value Crashes

Under `--strict`, `--capture`, or `--fuzz`, `SimSecret` wraps restricted values with metatable traps so arithmetic, ordering, indexing, length, and call bugs fail immediately like the live client:

```diff
- local pct = hp / maxHp              -- crashes when hp or maxHp is SimSecret (__div)
- if hp > 0 then label:SetText(hp)    -- crashes on secret compare (__lt / __le)
+ if not issecretvalue(hp) and not issecretvalue(maxHp) then
+   local pct = hp / maxHp            -- secret numbers stay secret through tonumber
+ end
+ label:SetText(tostring(hp))         -- display sink keeps marker without crashing
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Telemetry

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/metrics-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/metrics-light.svg">
  <img alt="wow-addon-sim measured telemetry" src=".github/assets/metrics-dark.svg" width="100%">
</picture>

### The Data Advantage

The sim's stub layer is generated from a **first-party capture of the live Forever client** (`data/forever-surface.json`, `ForeverBeacon`): **5,997 global functions** and **271 `C_` namespaces**, captured from **build 70245** (client `1.60.1`, interface `16001`). When your addon calls something, the sim knows whether it actually exists on the client. Nobody else in the Forever scene has this.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Reference

<details>
<summary><strong>CLI Flags &amp; Options</strong></summary>

`wow-addon-sim.mjs`:

```text
node wow-addon-sim.mjs <addon-dir>
  [--surface <surface.json>]
  [--events EV1,EV2,...]
  [--scenario name]
  [--strict]
  [--capture <capture.json>]
  [--fuzz [--seed N] [--cases K] [--out <repro.json>]]
```

- `--surface <file>`: override the default `data/forever-surface.json` client surface map.
- `--events EV1,...`: append custom events after the lifecycle or scenario sequence.
- `--scenario name`: run a named scenario (`login`, `combat`, `arena`, `target`, `zone`, `group`, `logout`, `secrets`, `ah`), a data scenario (`combat_burst`, `arena_restricted`, `raid_healing`), or comma-separated event names. Repeatable.
- `--strict`: load `strict-stubs.lua` to validate script names, argument types, API contracts, and `SimSecret` traps.
- `--capture <json>`: replay a live event+probe capture (`schemaVersion: 1`) or direct WhyHidden `/whh probe export` JSON via `capture.mjs` and `event-injector.lua`.
- `--fuzz`: run the deterministic Mulberry32 field-level secret-flip differential fuzzer (`fuzz.mjs`) with 1-minimal `ddmin` shrinking (`ddmin.mjs`). Defaults: `--seed 1`, `--cases 32`. Exits `1` when a secret-induced failure is found, `0` when clean.
- `--out <repro.json>`: write the shrunk minimal reproducer capture when `--fuzz` finds a failure.

`wow-addon-release.mjs`:

```text
node wow-addon-release.mjs <addon-dir> [--major|--minor|--patch] [--dry]
```

Runs the quality gate (lint, harness, sim), bumps the version, builds the release zip, tags, creates the GitHub release, and prepares the CurseForge upload.

</details>

<details>
<summary><strong>SimSecret Traps, Capture Replay &amp; Programmatic API</strong></summary>

`strict-stubs.lua` installs 13 metatable guards on `SimSecret` values:

- Arithmetic: `__add`, `__sub`, `__mul`, `__div`, `__mod`, `__pow`, `__unm`
- Comparison: `__lt`, `__le`
- Forbidden access: `__len`, `__call`, `__index`, `__newindex`

Strict mode also models `C_CurveUtil`, `CreateColor`, `Enum.LuaCurveType`, `LuaColorCurveObject`, and `LuaCurveObject` contracts:

- `AllowedWhenTainted`: `C_CurveUtil.EvaluateColorFromBoolean` and `C_CurveUtil.EvaluateColorValueFromBoolean` unwrap `SimSecret` booleans without throwing.
- `AllowedWhenUntainted`: `C_CurveUtil.EvaluateGameCurve`, `curve:SetType`, `curve:AddPoint`, `curve:Evaluate`, and `curve:EvaluateUnpacked` throw when given a `SimSecret` argument.
- `GameTooltip` permits only `OnTooltipCleared`, `OnTooltipAddMoney`, and `OnTooltipSetDefaultAnchor`, rejecting Midnight-removed `OnTooltipSetUnit`, `OnTooltipSetItem`, `OnTooltipSetSpell`, and `OnTooltipSetEquipmentSet` scripts.

`capture.mjs` (`CAPTURE_SCHEMA_VERSION = 1`) accepts both:

1. Live capture envelopes: `{ schemaVersion: 1, context, predicates, apis, events: [...] }`
2. Direct WhyHidden `/whh probe export` snapshots: `{ schemaVersion: 1, addon: "WhyHidden", snapshots: [...] }`

`wow-addon-sim.mjs` also exports `runSimulation()` and `parseCliArgs()` for programmatic embedding in harnesses and fuzz drivers. Layout checks live in `layout-validator.lua`, and allocation/handler counters live in `perf-instrument.lua`.

</details>

<details>
<summary><strong>Addons Built With This Stack &amp; Ecosystem</strong></summary>

- [WhyHidden](https://github.com/Booyaka101/whyhidden): explains what the client is hiding (CI cross-checked on every push via `.github/workflows/ci.yml`)
- [ClearCombatText](https://github.com/Booyaka101/clearcombattext): readable combat text under restrictions (CI cross-checked on every push via `.github/workflows/ci.yml`)
- [wow-secret-lint](https://github.com/Booyaka101/wow-secret-lint): the static linter that started it all

CI runs `npm test` plus `--strict` simulation against both `whyhidden` and `clearcombattext` across Ubuntu and Windows on Node 20 and 22.

</details>

<details>
<summary><strong>Docs, Changelog &amp; Known Limitations</strong></summary>

- [CHANGELOG.md](CHANGELOG.md): release notes through `v0.7.0` (strict `C_CurveUtil` and Midnight `GameTooltip` contracts, `wow-addon-release` Gate 2/3 repair, mojibake cleanup, capture replay, secret-flip differential fuzzer, `ddmin` shrinker).
- [GAPS.md](GAPS.md): engineering gap analysis (performance envelope budgets, CurseForge REST API, Ace3/LibStub dependency resolution, golden-file visual baselines).
- [VERIFICATION-2026-10-11.md](VERIFICATION-2026-10-11.md): full verification matrix across addons, scenarios, layout validation, and perf counters.
- Timing races and real server/game-data edge cases (actual spell IDs, unit names) still require in-game testing.

</details>

## License

[MIT](LICENSE)
