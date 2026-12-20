#!/usr/bin/env node
// wow-addon-sim — run a WoW addon headlessly and report errors without the game.
//
// Loads the addon's Lua files under fengari with a WoW API stub layer generated
// from real client captures, fires the lifecycle events, and reports anything
// that throws. The point: find the error at the terminal, not mid-raid.
//
// Usage:
//   node wow-addon-sim.mjs <addon-dir> [--surface <surface.json>] [--events PLAYER_LOGIN,...]

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fengari from 'fengari';
import { loadCaptureFile, normalizeCapture, toLuaLiteral } from './capture.mjs';
import { fuzzSecretFlips } from './fuzz.mjs';
const { lua, lauxlib } = fengari;

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
const defaultSurface = path.join(here, 'data', 'forever-surface.json');
const surfaceCache = new Map();

function loadSurface(surfacePath = null) {
    const actualSurface = surfacePath || (fs.existsSync(defaultSurface) ? defaultSurface : null);
    const cacheKey = actualSurface || '__none__';
    if (surfaceCache.has(cacheKey)) return surfaceCache.get(cacheKey);
    const surface = { globals: [], namespaces: {} };
    if (actualSurface) {
        const raw = JSON.parse(fs.readFileSync(actualSurface, 'utf8'));
        surface.globals = raw.functions || raw.globals || [];
        surface.namespaces = raw.namespaces || {};
    }
    const entry = {
        actualSurface,
        surface,
        knownGlobals: new Set(surface.globals || []),
        knownNamespaces: new Set(Object.keys(surface.namespaces || {})),
        stubCode: null,
    };
    entry.stubCode = buildStubCode(entry);
    surfaceCache.set(cacheKey, entry);
    return entry;
}

// ---------------------------------------------------------------------------
// Lua preamble: the WoW environment, stubbed

const PREAMBLE = `
-- error collector: any Lua error in any chunk lands here
SIM_ERRORS = {}
SIM_LOG = {}

local function sim_err(msg)
    SIM_ERRORS[#SIM_ERRORS + 1] = tostring(msg)
end

-- traceback on error
local function sim_pcall(fn, ...)
    local ok, err = xpcall(fn, debug.traceback, ...)
    if not ok then sim_err(err) end
    return ok
end
_G.sim_pcall = sim_pcall

-- ---------------------------------------------------------------------------
-- WoW frame system

SIM_FRAMES = {}
SIM_EVENT_SCRIPTS = {}
SIM_EVENT_HOOKS = {}

local frame_id = 0
CreateFrame = function(kind, name, parent, template)
    frame_id = frame_id + 1
    local f = {
        _kind = kind, _name = name or ("SimFrame" .. frame_id),
        _visible = false, _shown = false,
        _points = {}, _size = {w = 100, h = 100},
        _scripts = {}, _hooks = {},
        _children = {}, _textures = {}, _fonts = {},
    }
    SIM_FRAMES[#SIM_FRAMES + 1] = f

    f.Show = function(self) self._shown = true end
    f.Hide = function(self) self._shown = false end
    f.IsShown = function(self) return self._shown end
    f.IsVisible = function(self) return self._shown end
    f.SetSize = function(self, w, h) self._size = {w = w, h = h} end
    f.SetWidth = function(self, w) self._size.w = w end
    f.SetHeight = function(self, h) self._size.h = h end
    f.GetWidth = function(self) return self._size.w end
    f.GetHeight = function(self) return self._size.h end
    f.SetPoint = function(self, ...) self._points[#self._points + 1] = {...} end
    f.ClearAllPoints = function(self) self._points = {} end
    f.GetPoint = function(self, i)
        local p = self._points[i or #self._points]
        if p then return p[1], self, p[3] or "CENTER", p[4] or 0, p[5] or 0 end
        return nil
    end
    f.GetNumPoints = function(self) return #self._points end
    f.SetMovable = function() end
    f.EnableMouse = function() end
    f.SetClampedToScreen = function() end
    f.RegisterForDrag = function() end
    f.RegisterForClicks = function() end
    f.SetFrameStrata = function() end
    f.SetFrameLevel = function() end
    f.SetScale = function() end
    f.SetAlpha = function(self, a) self._alpha = a end
    f.GetAlpha = function(self) return self._alpha or 1 end
    f.StartMoving = function() end
    f.StopMovingOrSizing = function() end
    f.SetScript = function(self, name, fn) self._scripts[name] = fn end
    f.GetScript = function(self, name) return self._scripts[name] end
    f.HookScript = function(self, name, fn)
        local orig = self._scripts[name]
        self._hooks[name] = self._hooks[name] or {}
        table.insert(self._hooks[name], fn)
    end
    f.RegisterEvent = function(self, event)
        SIM_EVENT_SCRIPTS[event] = SIM_EVENT_SCRIPTS[event] or {}
        SIM_EVENT_SCRIPTS[event][self] = true
    end
    f.UnregisterEvent = function(self, event)
        if SIM_EVENT_SCRIPTS[event] then SIM_EVENT_SCRIPTS[event][self] = nil end
    end
    f.IsEventRegistered = function(self, event)
        return SIM_EVENT_SCRIPTS[event] and SIM_EVENT_SCRIPTS[event][self] or false
    end
    f.CreateTexture = function(self, ...)
        local t = { _points = {}, SetAllPoints = function() end, SetSize = function() end,
            SetTexture = function() end, SetColorTexture = function() end, SetTexCoord = function() end,
            SetVertexColor = function() end, SetDrawLayer = function() end, Show = function() end, Hide = function() end,
            SetPoint = function(...) t._points[#t._points+1] = {...} end, ClearAllPoints = function() t._points = {} end,
            GetSize = function() return 100, 100 end,
            SetBlendMode = function() end, SetDesaturated = function() end,
            SetGradient = function() end, SetMask = function() end }
        self._textures[#self._textures + 1] = t
        return t
    end
    f.CreateFontString = function(self, ...)
        -- construct first, attach methods after: closures inside a local-table
        -- initializer capture the GLOBAL fs (Lua scoping), which broke SetPoint
        -- the first time a pooled font string ever reached it (secrets sweep, 2026-10)
        local fs = { _points = {}, _text = "", _shown = false }
        fs.SetText = function(s, t) s._text = t end
        fs.GetText = function(s) return s._text end
        fs.SetFont = function() end
        fs.GetFont = function() return "SimFont.ttf", 16, "" end
        fs.SetFontObject = function() end
        fs.SetTextColor = function() end
        fs.SetJustifyH = function() end
        fs.SetJustifyV = function() end
        fs.SetPoint = function(...) fs._points[#fs._points+1] = {...} end
        fs.ClearAllPoints = function() fs._points = {} end
        fs.GetPoint = function(s, i)
            local p = s._points[i or #s._points]
            if p then return p[1], f, p[3] or "CENTER", p[4] or 0, p[5] or 0 end
            return nil
        end
        fs.SetSize = function() end
        fs.SetWidth = function() end
        fs.SetHeight = function() end
        fs.Show = function(s) s._shown = true end
        fs.Hide = function(s) s._shown = false end
        fs.SetAlpha = function() end
        fs.SetShadowColor = function() end
        fs.SetShadowOffset = function() end
        fs.SetSpacing = function() end
        fs.SetAllPoints = function() end
        fs.SetWordWrap = function() end
        fs.SetMaxLines = function() end
        fs.GetStringWidth = function() return 100 end
        fs.GetStringHeight = function() return 20 end
        fs.GetNumLines = function() return 1 end
        self._fonts[#self._fonts + 1] = fs
        return fs
    end
    f.CreateAnimationGroup = function(self)
        return { Play = function() end, Stop = function() end, SetScript = function() end,
            CreateAnimation = function()
                return { SetDuration = function() end, SetTarget = function() end,
                    SetOrder = function() end, SetFromAlpha = function() end,
                    SetToAlpha = function() end, SetOffset = function() end,
                    SetSmoothing = function() end }
            end }
    end
    f.SetNormalTexture = function() end
    f.SetPushedTexture = function() end
    f.SetHighlightTexture = function() end
    f.SetBackdrop = function() end
    f.SetBackdropColor = function() end
    f.SetBackdropBorderColor = function() end
    f.EnableDrawLayer = function() end

    return f
end

UIParent = CreateFrame("Frame", "UIParent")
GameTooltip = CreateFrame("Frame", "GameTooltip")
GameTooltip.AddLine = function(self, text) SIM_LOG[#SIM_LOG+1] = "[tooltip] " .. tostring(text) end
GameTooltip.AddDoubleLine = function(self, l, r) SIM_LOG[#SIM_LOG+1] = "[tooltip] " .. tostring(l) .. " | " .. tostring(r) end
GameTooltip.GetUnit = function(self) return "SimUnit", "target" end
GameTooltip.GetSpell = function(self) return nil end
GameTooltip.GetItem = function(self) return nil end
GameTooltip.GetAnchorType = function(self) return "ANCHOR_TOPLEFT" end
GameTooltip.SetOwner = function() end
GameTooltip.Show = function(self) end
GameTooltip.Hide = function(self) end
GameTooltip:IsShown()

-- ---------------------------------------------------------------------------
-- slash commands

SlashCmdList = {}
local function reg_slash(name)
    _G["SLASH_" .. name .. "1"] = "/" .. string.lower(name)
end

-- ---------------------------------------------------------------------------
-- WoW API stubs (generated from surface data at the JS level, injected below)

-- ---------------------------------------------------------------------------
-- utility stubs

local function safe_stub(name)
    return function(...)
        SIM_LOG[#SIM_LOG+1] = "[stub] " .. name .. "(" .. tostring(select('#', ...)) .. " args)"
        return nil
    end
end

-- some APIs need specific return shapes
local sim_clock = 1000.0
GetTime = function() return sim_clock end
GetFramerate = function() return 60 end
date = os.date
time = os.time
debugstack = function() return "" end
GetAddOnMetadata = function(addon, field) return nil end
IsAddOnLoaded = function(name) return name ~= nil end
GetNumAddOns = function() return 1 end
GetAddOnInfo = function(i) return "TestAddon", "Test", "Test", "OK", 1 end
EnableAddOn = function() end
DisableAddOn = function() end
ReloadUI = function() end
Quit = function() end
Logout = function() end

-- unit API (safe defaults)
local function stub_unit(fn)
    return function(unit, ...)
        if unit == "player" then return fn("player", ...) end
        return nil
    end
end

UnitName = function(u) return u == "player" and "SimPlayer" or "SimTarget" end
UnitExists = function(u) return u == "player" or u == "target" or u == "mouseover" end
UnitHealth = function(u) return 100 end
UnitHealthMax = function(u) return 100 end
UnitPower = function(u) return 50 end
UnitPowerMax = function(u) return 100 end
UnitPowerType = function(u) return 0, "MANA" end
UnitLevel = function(u) return 60 end
UnitClass = function(u) return "Druid", "DRUID" end
UnitRace = function(u) return "Night Elf", "NightElf" end
UnitFactionGroup = function(u) return "Alliance" end
UnitIsPlayer = function(u) return u == "player" end
UnitIsFriend = function() return true end
UnitIsEnemy = function() return false end
UnitCanAttack = function(a, b) return b ~= "player" and a == "player" end
UnitAffectingCombat = function(u) return false end
UnitIsDead = function(u) return false end
UnitIsGhost = function(u) return false end
UnitIsConnected = function(u) return true end
UnitGUID = function(u) return "Player-1234-567890" end
UnitCastingInfo = function(u) return nil end
UnitChannelInfo = function(u) return nil end
UnitBuff = function(u, i) return nil end
UnitDebuff = function(u, i) return nil end
UnitAura = function(u, i) return nil end
UnitDetailedThreatSituation = function(u, m) return 1, 50, 50, 10 end
UnitIsUnit = function(a, b) return a == b end
UnitInParty = function(u) return u == "player" end
UnitInRaid = function(u) return u == "player" end
GetNumPartyMembers = function() return 0 end
GetNumRaidMembers = function() return 0 end

-- instance / zone
GetInstanceInfo = function() return "Sim Zone", "none", 0, "Normal", 5, 0, false, 0 end
GetZoneText = function() return "Sim Zone" end
GetSubZoneText = function() return "" end
GetMinimapZoneText = function() return "Sim Zone" end
IsInInstance = function() return false, "none" end
IsInRaid = function() return false end
IsInGroup = function() return false end
InCombatLockdown = function() return false end

-- CVar
GetCVar = function(name) return nil end
GetCVarBool = function(name) return false end
SetCVar = function(name, value) SIM_LOG[#SIM_LOG+1] = "[cvar] " .. name .. " = " .. tostring(value) end

-- chat
print = function(...)
    local parts = {}
    for i = 1, select('#', ...) do parts[#parts + 1] = tostring(select(i, ...)) end
    SIM_LOG[#SIM_LOG+1] = "[print] " .. table.concat(parts, " ")
end

-- string helpers Blizzard provides
strtrim = function(s) return (s:gsub("^%s*(.-)%s*$", "%1")) end
strlower = string.lower
strupper = string.upper
strsplit = function(sep, str)
    local parts = {}
    for w in str:gmatch("[^" .. sep .. "]+") do parts[#parts + 1] = w end
    local up = unpack or table.unpack
    return up(parts)
end
strjoin = function(sep, ...) return table.concat({...}, sep) end
strmatch = string.match
strfind = string.find
strsub = string.sub
strrep = string.rep
strlen = string.len
strformat = string.format
BreakUpLargeNumbers = function(n) return tostring(n) end

-- color
RAID_CLASS_COLORS = {
    DRUID = { r = 1, g = 0.49, b = 0.04, colorStr = "ffff7d0a" },
    MAGE = { r = 0.41, g = 0.8, b = 0.94, colorStr = "ff69ccf0" },
    WARRIOR = { r = 0.78, g = 0.61, b = 0.43, colorStr = "ffc79c6e" },
}

-- locale strings that addons commonly use
MISS = "Miss"
DODGE = "Dodge"
PARRY = "Parry"
EVADE = "Evade"
IMMUNE = "Immune"
LOW_HEALTH = "Low health!"
LOW_MANA = "Low mana!"
ENTERING_COMBAT = "Entering combat"
LEAVING_COMBAT = "Leaving combat"

-- OnUpdate ticker: the live client runs these every frame; the sim advances the
-- clock and fires every registered handler so fade/rise loops get exercised
function sim_tick_onupdate(n)
    for i = 1, n do
        sim_clock = sim_clock + 1 / 60
        local elapsed = 1 / 60
        for _, f in ipairs(SIM_FRAMES) do
            local fn = f._scripts and f._scripts["OnUpdate"]
            if fn then sim_pcall(fn, f, elapsed) end
            if f._hooks and f._hooks["OnUpdate"] then
                for _, h in ipairs(f._hooks["OnUpdate"]) do sim_pcall(h, f, elapsed) end
            end
        end
    end
end

-- event dispatch helper (JS calls into this)
function sim_fire_event(event, ...)
    local fired = 0
    -- GetCurrentEventInfo() models "the current event's payload": the dispatch
    -- context decides what it returns, exactly like the real client
    SIM_LAST_EVENT_ARGS = { ... }
    -- call all SetScript handlers
    for frame in pairs(SIM_EVENT_SCRIPTS[event] or {}) do
        local fn = frame._scripts and frame._scripts["OnEvent"]
        if fn then
            fired = fired + 1
            sim_pcall(fn, frame, event, ...)
        end
    end
    -- call all HookScript handlers
    for frame in pairs(SIM_EVENT_SCRIPTS[event] or {}) do
        if frame._hooks and frame._hooks["OnEvent"] then
            for _, fn in ipairs(frame._hooks["OnEvent"]) do
                fired = fired + 1
                sim_pcall(fn, frame, event, ...)
            end
        end
    end
    return fired
end

-- addon-loaded data
function sim_addon_loaded(name)
    sim_fire_event("ADDON_LOADED", name)
end

function sim_player_login()
    sim_fire_event("PLAYER_LOGIN")
end

function sim_player_entering_world()
    sim_fire_event("PLAYER_ENTERING_WORLD", true, true, 0)
end
`;

// ---------------------------------------------------------------------------
// build the full stub environment with the captured surface

function buildStubCode({ surface, knownGlobals, knownNamespaces }) {
    const lines = [];
    // namespace tables
    for (const ns of knownNamespaces) {
        const members = surface.namespaces[ns] || [];
        lines.push(`if not ${ns} then ${ns} = {} end`);
        for (const m of members) {
            lines.push(`${ns}.${m} = ${ns}.${m} or function(...) SIM_LOG[#SIM_LOG+1] = "[stub] ${ns}.${m}()" return nil end`);
        }
    }
    // standalone globals that aren't Lua builtins
    const luaBuiltins = new Set(['print', 'pairs', 'ipairs', 'tostring', 'tonumber', 'type',
        'error', 'pcall', 'xpcall', 'select', 'unpack', 'next', 'setmetatable', 'getmetatable',
        'rawget', 'rawset', 'rawequal', 'assert', 'collectgarbage', 'gcinfo',
        'math', 'string', 'table', 'os', 'io', 'coroutine', 'package', 'debug']);
    for (const g of knownGlobals) {
        if (luaBuiltins.has(g) || g.startsWith('_')) continue;
        if (knownNamespaces.has(g)) continue;
        // only stub if it looks like a function name (CamelCase or starts lowercase with camel)
        if (/^[A-Z]/.test(g) || /^(get|set|is|has|can|do|use|find|create|register|unregister|enable|disable)/i.test(g)) {
            lines.push(`if not ${g} then ${g} = function(...) SIM_LOG[#SIM_LOG+1] = "[stub] ${g}()" return nil end end`);
        }
    }
    return lines.join('\n');
}

// ---------------------------------------------------------------------------
// read the addon

function readToc(dir) {
    const tocFile = fs.readdirSync(dir).find(f => f.toLowerCase().endsWith('.toc'));
    if (!tocFile) throw new Error(`no .toc file in ${dir}`);
    const tocPath = path.join(dir, tocFile);
    const tocText = fs.readFileSync(tocPath, 'utf8');
    const files = [];
    const meta = {};
    for (const line of tocText.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('##')) {
            const m = trimmed.match(/^##\s*(\w+):\s*(.*)/);
            if (m) meta[m[1]] = m[2];
        } else if (trimmed && !trimmed.startsWith('#')) {
            files.push(trimmed.replace(/\\/g, '/'));
        }
    }
    return { meta, files, dir, tocFile };
}

// ---------------------------------------------------------------------------
// scenario system: named gameplay states that fire a realistic event sequence

const SCENARIOS = {
    login: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD'],
    combat: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'PLAYER_REGEN_DISABLED',
             'UNIT_COMBAT', 'COMBAT_TEXT_UPDATE', 'UNIT_HEALTH', 'UNIT_POWER_UPDATE'],
    arena: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'ZONE_CHANGED_NEW_AREA',
            'PLAYER_REGEN_DISABLED', 'COMBAT_TEXT_UPDATE', 'UNIT_HEALTH'],
    target: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'PLAYER_TARGET_CHANGED',
             'UPDATE_MOUSEOVER_UNIT', 'UNIT_AURA'],
    zone: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'ZONE_CHANGED_NEW_AREA',
           'ZONE_CHANGED', 'MINIMAP_ZONE_CHANGED', 'PLAYER_ENTERING_WORLD'],
    group: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'GROUP_ROSTER_UPDATE',
            'PARTY_MEMBERS_CHANGED', 'UNIT_HEALTH', 'UNIT_POWER_UPDATE'],
    logout: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'PLAYER_LEAVING_WORLD', 'PLAYER_LOGOUT'],
    secrets: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'COMBAT_TEXT_UPDATE'],
    ah: ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', 'AH_SCAN', 'BROWSE_SWEEP'],
};

function getScenarioEvents(name) {
    if (SCENARIOS[name]) return SCENARIOS[name];
    // treat as comma-separated event names
    return name.split(',').map(e => e.trim());
}

// ---------------------------------------------------------------------------
// simulation runner (reusable for CLI, --capture replay, and --fuzz trials)

function safeJsString(L, index) {
    try {
        const t = lua.lua_tostring(L, index);
        return t ? fengari.to_jsstring(t) : '';
    } catch {
        return '(non-utf8)';
    }
}

function readLuaStringList(L, globalName) {
    const out = [];
    lua.lua_getglobal(L, fengari.to_luastring(globalName));
    lua.lua_pushnil(L);
    while (lua.lua_next(L, -2) !== 0) {
        out.push(safeJsString(L, -1));
        lua.lua_pop(L, 1);
    }
    lua.lua_pop(L, 1);
    return out;
}

export function runSimulation({
    addonDir,
    surfacePath = null,
    extraEvents = [],
    scenarios = [],
    strictMode = false,
    capture = null,
    quiet = false,
} = {}) {
    const log = quiet ? () => {} : (...m) => console.log(...m);
    const errLog = quiet ? () => {} : (...m) => console.error(...m);

    const surfaceInfo = loadSurface(surfacePath);
    const toc = readToc(addonDir);
    const normalizedCapture = capture ? normalizeCapture(capture) : null;

    log(`\nwow-addon-sim: ${toc.meta.Title || path.basename(addonDir)} v${toc.meta.Version || '?'}`);
    log(`  TOC: ${toc.tocFile} (${toc.meta.Interface || 'no interface'})`);
    log(`  Files: ${toc.files.join(', ')}`);
    log(`  Surface: ${surfaceInfo.actualSurface ? path.basename(surfaceInfo.actualSurface) : 'none (minimal stubs only)'} (${surfaceInfo.knownGlobals.size} globals, ${surfaceInfo.knownNamespaces.size} namespaces)`);

    let fullProgram = PREAMBLE + '\n' + surfaceInfo.stubCode + '\n';
    fullProgram += 'SIM_ADDON_NAMESPACE = {}\n';

    // Load strict-stubs when --strict OR when replaying a capture (so SimSecret/issecretvalue
    // semantics are always active), swapping CreateFrame/GameTooltip only under --strict.
    if (strictMode || normalizedCapture) {
        const strictPath = path.join(here, 'strict-stubs.lua');
        if (fs.existsSync(strictPath)) {
            const strictCode = fs.readFileSync(strictPath, 'utf8');
            fullProgram += '\n' + strictCode + '\n';
            if (strictMode) {
                fullProgram += `
-- swap in strict versions
CreateFrame = StrictCreateFrame
GameTooltip = StrictGameTooltip
`;
                log('  Mode: STRICT (validates script names, argument types, API contracts)');
            }
        }
    }

    const L = lua.lua_newstate();
    fengari.lualib.luaL_openlibs(L);

    let hadErrors = false;
    const collectedErrors = [];
    const layoutErrors = [];
    let perfReport = '';
    let captureEventsFired = 0;

    try {
        let status = lauxlib.luaL_dostring(L, fengari.to_luastring(fullProgram));
        if (status !== lua.LUA_OK) {
            const msg = `STUB LAYER ERROR: ${safeJsString(L, -1) || 'unknown'}`;
            errLog(msg);
            return { hadErrors: true, errors: [msg], logs: [], layoutErrors, perfReport, captureEventsFired, toc };
        }

        // load each addon file
        for (const file of toc.files) {
            const filePath = path.join(addonDir, file);
            if (!fs.existsSync(filePath)) {
                const msg = `MISSING: ${file}`;
                errLog(`  ${msg}`);
                collectedErrors.push(msg);
                hadErrors = true;
                continue;
            }
            const code = fs.readFileSync(filePath, 'utf8');
            const wrapped = `sim_pcall(function(...) ${code} end, ${JSON.stringify(toc.meta.Title || path.basename(addonDir))}, SIM_ADDON_NAMESPACE)`;
            status = lauxlib.luaL_dostring(L, fengari.to_luastring(wrapped));
            if (status !== lua.LUA_OK) {
                const msg = `LOAD ERROR in ${file}: ${safeJsString(L, -1) || 'unknown'}`;
                errLog(`  ${msg}`);
                collectedErrors.push(msg);
                hadErrors = true;
            }
        }

        // fire lifecycle events (plus scenarios)
        let events;
        if (scenarios.length > 0) {
            events = scenarios.flatMap(s => getScenarioEvents(s));
            log(`  Scenarios: ${scenarios.join(', ')} (${events.length} events)`);
        } else {
            events = ['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD', ...extraEvents];
        }
        for (const ev of events) {
            if (scenarios.includes('ah') && ev === 'AH_SCAN') {
                lua.lua_getglobal(L, fengari.to_luastring('sim_run_ah_scan'));
                if (lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) {
                    const msg = `DISPATCH ERROR (ah scan): ${safeJsString(L, -1) || 'unknown'}`;
                    errLog(`  ${msg}`);
                    collectedErrors.push(msg);
                    hadErrors = true;
                }
                continue;
            }
            if (scenarios.includes('ah') && ev === 'BROWSE_SWEEP') {
                lua.lua_getglobal(L, fengari.to_luastring('sim_run_browse_sweep'));
                if (lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) {
                    const msg = `DISPATCH ERROR (browse sweep): ${safeJsString(L, -1) || 'unknown'}`;
                    errLog(`  ${msg}`);
                    collectedErrors.push(msg);
                    hadErrors = true;
                }
                continue;
            }
            if (scenarios.includes('secrets') && ev === 'COMBAT_TEXT_UPDATE') {
                lua.lua_getglobal(L, fengari.to_luastring('sim_run_secret_sweep'));
                if (lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) {
                    const msg = `DISPATCH ERROR (secrets sweep): ${safeJsString(L, -1) || 'unknown'}`;
                    errLog(`  ${msg}`);
                    collectedErrors.push(msg);
                    hadErrors = true;
                }
                continue;
            }
            lua.lua_getglobal(L, fengari.to_luastring(
                ev === 'ADDON_LOADED' ? 'sim_addon_loaded'
                : ev === 'PLAYER_LOGIN' ? 'sim_player_login'
                : 'sim_player_entering_world'
            ));
            if (ev === 'ADDON_LOADED') lua.lua_pushstring(L, fengari.to_luastring(toc.meta.Title || path.basename(addonDir)));
            const callStatus = lua.lua_pcall(L, ev === 'ADDON_LOADED' ? 1 : 0, 0, 0);
            if (callStatus !== lua.LUA_OK) {
                const msg = `EVENT ERROR (${ev}): ${safeJsString(L, -1) || 'unknown'}`;
                errLog(`  ${msg}`);
                collectedErrors.push(msg);
                hadErrors = true;
            } else if (!['ADDON_LOADED', 'PLAYER_LOGIN', 'PLAYER_ENTERING_WORLD'].includes(ev)) {
                lua.lua_getglobal(L, fengari.to_luastring('sim_fire_event'));
                lua.lua_pushstring(L, fengari.to_luastring(ev));
                if (lua.lua_pcall(L, 1, 0, 0) !== lua.LUA_OK) {
                    const msg = `DISPATCH ERROR (${ev}): ${safeJsString(L, -1) || 'unknown'}`;
                    errLog(`  ${msg}`);
                    collectedErrors.push(msg);
                    hadErrors = true;
                }
            }
        }

        // tick OnUpdate handlers after lifecycle events
        lua.lua_getglobal(L, fengari.to_luastring('sim_tick_onupdate'));
        lua.lua_pushnumber(L, 120);
        if (lua.lua_pcall(L, 1, 0, 0) !== lua.LUA_OK) {
            const msg = `TICK ERROR (onupdate): ${safeJsString(L, -1) || 'unknown'}`;
            errLog(`  ${msg}`);
            collectedErrors.push(msg);
            hadErrors = true;
        }

        // load event-injector and perf modules
        const injectorPath = path.join(here, 'event-injector.lua');
        const perfPath = path.join(here, 'perf-instrument.lua');

        if (fs.existsSync(injectorPath)) {
            const injectorCode = fs.readFileSync(injectorPath, 'utf8');
            if (lauxlib.luaL_dostring(L, fengari.to_luastring(injectorCode)) !== lua.LUA_OK) {
                errLog('  INJECTOR: failed to load (non-fatal)');
            }
        }

        if (fs.existsSync(perfPath)) {
            const perfCode = fs.readFileSync(perfPath, 'utf8');
            if (lauxlib.luaL_dostring(L, fengari.to_luastring(perfCode)) !== lua.LUA_OK) {
                errLog('  PERF: failed to load (non-fatal)');
            }
        }

        // replay live-capture events and empirical probe overrides when provided
        if (normalizedCapture) {
            const captureScript = `SIM_CAPTURE_DATA = ${toLuaLiteral(normalizedCapture)}\nreturn sim_replay_capture(SIM_CAPTURE_DATA)`;
            const cStatus = lauxlib.luaL_dostring(L, fengari.to_luastring(captureScript));
            if (cStatus !== lua.LUA_OK) {
                const msg = `CAPTURE REPLAY ERROR: ${safeJsString(L, -1) || 'unknown'}`;
                errLog(`  ${msg}`);
                collectedErrors.push(msg);
                hadErrors = true;
            } else {
                captureEventsFired = lua.lua_tonumber(L, -1) || 0;
                lua.lua_pop(L, 1);
                log(`  Capture: replayed ${normalizedCapture.events.length} event(s) (${captureEventsFired} handler call(s))`);
                // Tick OnUpdate/C_Timer callbacks triggered during capture replay.
                lua.lua_getglobal(L, fengari.to_luastring('sim_tick_onupdate'));
                lua.lua_pushnumber(L, 60);
                lua.lua_pcall(L, 1, 0, 0);
            }
        }

        // data-rich scenarios that exercise actual addon logic
        const DATA_SCENARIOS = {
            combat_burst: () => {
                lua.lua_getglobal(L, fengari.to_luastring('sim_inject_units'));
                lua.lua_pcall(L, 0, 0, 0);
                lua.lua_getglobal(L, fengari.to_luastring('sim_combat_sequence'));
                lua.lua_pcall(L, 0, 0, 0);
            },
            arena_restricted: () => {
                lua.lua_getglobal(L, fengari.to_luastring('sim_enable_restrictions'));
                lua.lua_pcall(L, 0, 0, 0);
                lua.lua_getglobal(L, fengari.to_luastring('sim_enter_arena'));
                lua.lua_pcall(L, 0, 0, 0);
                lua.lua_getglobal(L, fengari.to_luastring('sim_inject_units'));
                lua.lua_pcall(L, 0, 0, 0);
                lua.lua_getglobal(L, fengari.to_luastring('sim_player_login'));
                lua.lua_pcall(L, 0, 0, 0);
            },
            raid_healing: () => {
                lua.lua_getglobal(L, fengari.to_luastring('sim_enable_restrictions'));
                lua.lua_pcall(L, 0, 0, 0);
                lua.lua_getglobal(L, fengari.to_luastring('sim_enter_raid'));
                lua.lua_pcall(L, 0, 0, 0);
                lua.lua_getglobal(L, fengari.to_luastring('sim_inject_units'));
                lua.lua_pcall(L, 0, 0, 0);
                for (const mtype of ['ENTERING_COMBAT', 'HEAL', 'HEAL_CRIT', 'PERIODICHEAL', 'ABSORB', 'HEAL', 'HEAL_CRIT']) {
                    lua.lua_getglobal(L, fengari.to_luastring('sim_combat_event'));
                    lua.lua_pushstring(L, fengari.to_luastring(mtype));
                    lua.lua_pcall(L, 1, 0, 0);
                }
            },
        };

        for (const s of scenarios) {
            if (DATA_SCENARIOS[s]) {
                log(`  Running data scenario: ${s}`);
                DATA_SCENARIOS[s]();
            }
        }

        // layout validation
        if (fs.existsSync(path.join(here, 'layout-validator.lua'))) {
            const validatorCode = fs.readFileSync(path.join(here, 'layout-validator.lua'), 'utf8');
            if (lauxlib.luaL_dostring(L, fengari.to_luastring(validatorCode)) === lua.LUA_OK) {
                lua.lua_getglobal(L, fengari.to_luastring('sim_validate_layout'));
                if (lua.lua_pcall(L, 0, 2, 0) === lua.LUA_OK) {
                    const errCount = lua.lua_tonumber(L, -2);
                    if (errCount > 0) {
                        lua.lua_getglobal(L, fengari.to_luastring('sim_layout_errors_json'));
                        lua.lua_pcall(L, 0, 1, 0);
                        const errsJson = lua.lua_tostring(L, -1);
                        const errs = JSON.parse(errsJson ? (() => { try { return fengari.to_jsstring(errsJson); } catch { return '[]'; } })() : '[]');
                        errs.forEach(e => {
                            errLog(`  LAYOUT: ${e}`);
                            layoutErrors.push(e);
                        });
                        hadErrors = true;
                        lua.lua_pop(L, 1);
                    } else {
                        log('  Layout: valid (all structural checks passed)');
                    }
                } else {
                    errLog(`  LAYOUT: validator itself errored: ${safeJsString(L, -1)}`);
                }
                lua.lua_pop(L, 2);
            } else {
                const verr = lua.lua_tostring(L, -1);
                errLog(`  LAYOUT: validator failed to load: ${verr ? (() => { try { return fengari.to_jsstring(verr); } catch { return 'non-utf8'; } })() : 'unknown'}`);
            }
        }

        // performance report and budget check
        {
            lua.lua_getglobal(L, fengari.to_luastring('sim_perf_report'));
            if (lua.lua_pcall(L, 0, 1, 0) === lua.LUA_OK) {
                perfReport = safeJsString(L, -1);
                log(`  Perf: ${perfReport.replace(/\n/g, ' | ')}`);
                lua.lua_pop(L, 1);
            }
            lua.lua_getglobal(L, fengari.to_luastring('sim_check_performance'));
            if (lua.lua_pcall(L, 0, 2, 0) === lua.LUA_OK) {
                const issueCount = lua.lua_tonumber(L, -2);
                if (issueCount > 0) {
                    errLog(`  PERF: ${issueCount} budget concern(s) — run with --verbose for details`);
                    hadErrors = true;
                }
                lua.lua_pop(L, 2);
            }
        }

        const simErrors = readLuaStringList(L, 'SIM_ERRORS');
        simErrors.forEach(e => errLog(`  ERROR: ${e}`));
        collectedErrors.push(...simErrors);
        if (simErrors.length > 0) hadErrors = true;

        const logTexts = readLuaStringList(L, 'SIM_LOG');
        const logLines = logTexts.slice(-200);
        log(`\n  Log (${logTexts.length} entries, last ${logLines.length}):`);
        logLines.forEach(l => log(`    ${l}`));

        return {
            hadErrors,
            errors: collectedErrors,
            logs: logTexts,
            layoutErrors,
            perfReport,
            captureEventsFired,
            toc,
        };
    } finally {
        lua.lua_close(L);
    }
}

export function parseCliArgs(argv) {
    const opts = {
        addonDir: null,
        surfacePath: null,
        extraEvents: [],
        scenarios: [],
        strictMode: false,
        capturePath: null,
        fuzz: false,
        seed: 1,
        cases: 32,
        outPath: null,
    };
    const nextVal = (arg, idx) => {
        const eq = arg.indexOf('=');
        if (eq !== -1) return { val: arg.slice(eq + 1), step: 0 };
        if (idx + 1 >= argv.length) throw new Error(`option "${arg}" requires a value`);
        return { val: argv[idx + 1], step: 1 };
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--strict') opts.strictMode = true;
        else if (a === '--fuzz') opts.fuzz = true;
        else if (a === '--surface' || a.startsWith('--surface=')) {
            const { val, step } = nextVal(a, i); opts.surfacePath = val; i += step;
        } else if (a === '--events' || a.startsWith('--events=')) {
            const { val, step } = nextVal(a, i); opts.extraEvents = val.split(',').filter(Boolean); i += step;
        } else if (a === '--scenario' || a.startsWith('--scenario=')) {
            const { val, step } = nextVal(a, i); opts.scenarios.push(val); i += step;
        } else if (a === '--capture' || a.startsWith('--capture=')) {
            const { val, step } = nextVal(a, i); opts.capturePath = val; i += step;
        } else if (a === '--seed' || a.startsWith('--seed=')) {
            const { val, step } = nextVal(a, i);
            opts.seed = Number(val);
            if (!Number.isFinite(opts.seed)) throw new Error(`invalid --seed "${val}"`);
            i += step;
        } else if (a === '--cases' || a.startsWith('--cases=')) {
            const { val, step } = nextVal(a, i);
            opts.cases = Number(val);
            if (!Number.isInteger(opts.cases) || opts.cases < 1) throw new Error(`invalid --cases "${val}"`);
            i += step;
        } else if (a === '--out' || a.startsWith('--out=')) {
            const { val, step } = nextVal(a, i); opts.outPath = val; i += step;
        } else if (!a.startsWith('-') && !opts.addonDir) {
            opts.addonDir = a;
        } else {
            throw new Error(`unknown option "${a}"`);
        }
    }
    return opts;
}

function runCli() {
    let opts;
    try {
        opts = parseCliArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`wow-addon-sim: ${err.message}`);
        process.exit(2);
    }
    if (!opts.addonDir) {
        console.error(
            'usage: node wow-addon-sim.mjs <addon-dir> [--surface <surface.json>] [--events EV1,...] ' +
            '[--scenario name] [--strict] [--capture <capture.json>] [--fuzz [--seed N] [--cases K] [--out <repro.json>]]'
        );
        process.exit(2);
    }

    const capture = opts.capturePath ? loadCaptureFile(opts.capturePath) : null;

    if (opts.fuzz) {
        const result = fuzzSecretFlips({
            capture,
            seed: Number.isFinite(opts.seed) ? opts.seed : 1,
            cases: Number.isFinite(opts.cases) ? opts.cases : 32,
            execute: (trialCapture) =>
                runSimulation({
                    addonDir: opts.addonDir,
                    surfacePath: opts.surfacePath,
                    strictMode: true,
                    capture: trialCapture,
                    quiet: true,
                }),
        });

        console.log(`\nwow-addon-sim fuzz: ${opts.addonDir} (seed=${result.seed}, trials=${result.trialsRun}, candidates=${result.candidateFields})`);
        if (!result.found) {
            console.log('  RESULT: CLEAN - no secret-flip violations found');
            process.exit(0);
        }

        console.log(`  Witness: ${result.witnessEvents} event(s), ${result.witnessFlips} flipped field(s)`);
        console.log(`  Minimized (ddmin, ${result.shrinkEvaluations} evals): ${result.minimalEvents} event(s), ${result.minimalFlips.length} flipped field(s)`);
        for (const f of result.minimalFlips) {
            console.log(`    - ${f.event ? `${f.event}[${f.eventIndex}].` : ''}${f.field}`);
        }
        for (const e of result.minimalErrors) {
            console.error(`  ERROR: ${e.split('\n')[0]}`);
        }
        if (opts.outPath) {
            fs.mkdirSync(path.dirname(path.resolve(opts.outPath)), { recursive: true });
            fs.writeFileSync(opts.outPath, JSON.stringify(result.reproducer, null, 2) + '\n', 'utf8');
            console.log(`  Reproducer written to: ${opts.outPath}`);
        }
        console.log('\n  RESULT: SECRET-FLIP VIOLATION FOUND');
        process.exit(1);
    }

    const res = runSimulation({
        addonDir: opts.addonDir,
        surfacePath: opts.surfacePath,
        extraEvents: opts.extraEvents,
        scenarios: opts.scenarios,
        strictMode: opts.strictMode,
        capture,
    });

    if (res.hadErrors) {
        console.log(`\n  RESULT: ${res.errors.length > 0 ? res.errors.length : 'some'} error(s) found`);
        process.exit(1);
    }
    console.log('\n  RESULT: CLEAN — no errors on load or lifecycle events');
    process.exit(0);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) runCli();
