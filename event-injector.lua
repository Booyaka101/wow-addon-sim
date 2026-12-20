-- Event data injector: replays realistic event payloads into the sim.
--
-- The Beacon captures contain real data from the live Forever client —
-- actual combat text events, actual auras, actual unit information. This
-- module injects that data through the stub layer so addons process real
-- values, not nil returns. The sim graduates from "doesn't crash" to
-- "produces the correct output."

-- combat text event data: what GetCurrentEventInfo returns per type
-- (shape: data, arg2, arg3 — matching Blizzard's CombatText.lua reader)
local COMBAT_TEXT_EVENTS = {
    SPELL_DAMAGE        = { data = 4912, a2 = nil, a3 = nil },
    SPELL_DAMAGE_CRIT   = { data = 12740, a2 = nil, a3 = nil },
    DAMAGE              = { data = 340, a2 = nil, a3 = nil },
    DAMAGE_CRIT         = { data = 891, a2 = nil, a3 = nil },
    PERIODICAURA_DAMAGE = { data = 127, a2 = nil, a3 = nil },
    HEAL                = { data = 1208, a2 = nil, a3 = nil },
    HEAL_CRIT           = { data = 3105, a2 = nil, a3 = nil },
    PERIODICHEAL        = { data = 89, a2 = nil, a3 = nil },
    ABSORB              = { data = 450, a2 = 120, a3 = nil },
    RESIST              = { data = nil, a2 = 230, a3 = nil },
    MISS                = { data = "Miss", a2 = nil, a3 = nil },
    DODGE               = { data = "Dodge", a2 = nil, a3 = nil },
    AURA_START          = { data = "Clearcasting", a2 = nil, a3 = nil },
    AURA_END            = { data = "Clearcasting", a2 = nil, a3 = nil },
    AURA_START_HARMFUL  = { data = "Rend", a2 = nil, a3 = nil },
    ENTERING_COMBAT     = { data = "Entering combat", a2 = nil, a3 = nil },
    LEAVING_COMBAT      = { data = "Leaving combat", a2 = nil, a3 = nil },
    HEALTH_LOW          = { data = "Low health!", a2 = nil, a3 = nil },
    MANA_LOW            = { data = "Low mana!", a2 = nil, a3 = nil },
    HONOR_GAINED        = { data = 42, a2 = nil, a3 = nil },
    COMBO_POINTS        = { data = 3, a2 = nil, a3 = nil },
    EXPERIENCE_GAINED   = { data = 250, a2 = nil, a3 = nil },
}

-- track which event data to return next
local pending_event_data = nil

-- install a data-aware GetCurrentEventInfo that returns realistic values
-- when the injector has staged data for the current event type
function sim_inject_combat_text(mtype)
    local e = COMBAT_TEXT_EVENTS[mtype]
    if e then
        pending_event_data = e
    end
end

-- wrap the existing C_CombatText.GetCurrentEventInfo stub to return
-- injected data when available, falling back to the original stub
if C_CombatText and C_CombatText.GetCurrentEventInfo then
    local orig = C_CombatText.GetCurrentEventInfo
    C_CombatText.GetCurrentEventInfo = function()
        if pending_event_data then
            local e = pending_event_data
            pending_event_data = nil
            return e.data, e.a2, e.a3
        end
        return orig()
    end
end

-- fire a combat text event with data: the full pipeline test
function sim_combat_event(mtype)
    sim_inject_combat_text(mtype)
    return sim_fire_event("COMBAT_TEXT_UPDATE", mtype)
end

-- fire a realistic combat sequence: the events a DPS player sees in 3 seconds
function sim_combat_sequence()
    local events = {
        "ENTERING_COMBAT", "SPELL_DAMAGE", "SPELL_DAMAGE", "DAMAGE",
        "SPELL_DAMAGE_CRIT", "SPELL_DAMAGE", "HEAL", "SPELL_DAMAGE",
        "PERIODICAURA_DAMAGE", "DAMAGE_CRIT", "SPELL_DAMAGE", "MISS",
        "SPELL_DAMAGE_CRIT", "AURA_START", "SPELL_DAMAGE", "HEAL_CRIT",
        "SPELL_DAMAGE", "COMBO_POINTS", "SPELL_DAMAGE", "PERIODICHEAL",
        "SPELL_DAMAGE", "SPELL_DAMAGE", "LEAVING_COMBAT",
    }
    local fired = 0
    for _, mtype in ipairs(events) do
        fired = fired + sim_combat_event(mtype)
    end
    return fired
end

-- C_Secrets injector: make restrictions active and specific values hidden
function sim_enable_restrictions()
    if C_Secrets then
        C_Secrets.HasSecretRestrictions = function() return true end
        C_Secrets.ShouldUnitIdentityBeSecret = function(u) return u ~= "player" end
        C_Secrets.ShouldUnitHealthMaxBeSecret = function(u) return u ~= "player" end
        C_Secrets.ShouldUnitPowerBeSecret = function(u, p) return u ~= "player" end
        C_Secrets.ShouldUnitPowerMaxBeSecret = function(u, p) return u ~= "player" end
        C_Secrets.ShouldUnitStatsBeSecret = function(u) return u ~= "player" end
        C_Secrets.ShouldUnitSpellCastingBeSecret = function(u) return u ~= "player" end
        C_Secrets.ShouldUnitSpellCastBeSecret = function(u, s) return u ~= "player" end
        C_Secrets.ShouldUnitThreatValuesBeSecret = function(a, b) return true end
        C_Secrets.ShouldAurasBeSecret = function() return false end
        C_Secrets.ShouldCooldownsBeSecret = function() return false end
    end
end

-- unit data injector: make units return realistic values
function sim_inject_units()
    UnitHealth = function(u) return u == "player" and 45000 or 67000 end
    UnitHealthMax = function(u) return u == "player" and 52000 or 85000 end
    UnitPower = function(u) return 30000 end
    UnitPowerMax = function(u) return 40000 end
    UnitPowerType = function(u) return 0, "MANA" end
    UnitName = function(u) return u == "player" and "Testself" or "Bogbeast" end
    UnitCastingInfo = function(u)
        if u == "target" then
            return "Fireball", "Fireball", 136116, 1000, 3500, false, "cast-1", false, 12345
        end
        return nil
    end
    UnitChannelInfo = function(u)
        if u == "target" then
            return "Drain Life", "Drain Life", 136148, 2000, 6000, false, true, 689
        end
        return nil
    end
end

-- instance data injector: simulate being in an arena
function sim_enter_arena()
    GetInstanceInfo = function() return "Nagrand Arena", "arena", 0, "Arena", 2, 0, false, 0 end
    IsInInstance = function() return true, "arena" end
end

function sim_enter_raid()
    GetInstanceInfo = function() return "Blackwing Lair", "raid", 3, "Normal", 40, 0, false, 0 end
    IsInInstance = function() return true, "raid" end
end

function sim_enter_world()
    GetInstanceInfo = function() return "Orgrimmar", "none", 0, "Normal", 0, 0, false, 0 end
    IsInInstance = function() return false, "none" end
end

-- ---------------------------------------------------------------------------
-- Live-capture and probe-matrix replay (--capture <json>)
-- Applies empirical C_Secrets predicates, API return overrides (plain or
-- SimSecret-marked), and recorded event payloads in sequence.

local function sim_mark_value(val, is_secret)
    if type(val) == "table" and val.__simSecret == true then
        if SimSecret and SimSecret.mark then return SimSecret.mark(val.value, val.display) end
        return val.value
    end
    if is_secret and val ~= nil and SimSecret and SimSecret.mark then
        return SimSecret.mark(val)
    end
    return val
end

local function sim_set_api_path(path, fn)
    local parts = {}
    for part in path:gmatch("[^%.]+") do parts[#parts + 1] = part end
    if #parts == 0 then return nil end
    local cur = _G
    for i = 1, #parts - 1 do
        local key = parts[i]
        if type(cur[key]) ~= "table" then cur[key] = {} end
        cur = cur[key]
    end
    local leaf = parts[#parts]
    local prev = cur[leaf]
    cur[leaf] = fn
    return function() cur[leaf] = prev end
end

local function sim_install_api_map(apis)
    local restores = {}
    if type(apis) ~= "table" then return restores end
    local up = unpack or table.unpack
    for api_name, spec in pairs(apis) do
        if type(spec) == "table" and type(spec.returns) == "table" then
            local ret_specs = spec.returns
            local restore = sim_set_api_path(api_name, function()
                local vals = {}
                local count = ret_specs.n or #ret_specs
                for i = 1, count do
                    local rs = ret_specs[i]
                    if type(rs) == "table" then
                        vals[i] = sim_mark_value(rs.value, rs.secret == true)
                    else
                        vals[i] = rs
                    end
                end
                return up(vals, 1, count)
            end)
            if restore then restores[#restores + 1] = restore end
        end
    end
    return restores
end

function sim_apply_probe(capture)
    if type(capture) ~= "table" then return end
    local ctx = capture.context
    if type(ctx) == "table" then
        if ctx.instanceType ~= nil then
            local itype = tostring(ctx.instanceType)
            local iname = tostring(ctx.instanceName or "Captured Zone")
            GetInstanceInfo = function() return iname, itype, 0, "Normal", 5, 0, false, 0 end
            IsInInstance = function() return itype ~= "none", itype end
        end
        if ctx.inCombat ~= nil then
            local combat = ctx.inCombat == true
            InCombatLockdown = function() return combat end
            UnitAffectingCombat = function(u) return u == "player" and combat or false end
        end
        if ctx.hasSecretRestrictions ~= nil then
            C_Secrets = C_Secrets or {}
            local restricted = ctx.hasSecretRestrictions == true
            C_Secrets.HasSecretRestrictions = function() return restricted end
        end
    end
    if type(capture.predicates) == "table" then
        C_Secrets = C_Secrets or {}
        for pred_name, pred_val in pairs(capture.predicates) do
            if type(pred_val) == "boolean" then
                local v = pred_val
                C_Secrets[pred_name] = function() return v end
            end
        end
    end
    if type(capture.apis) == "table" then
        sim_install_api_map(capture.apis)
    end
end

function sim_replay_capture(capture)
    if type(capture) ~= "table" then return 0 end
    sim_apply_probe(capture)

    -- Ensure C_CombatText.GetCurrentEventInfo honors staged capture payloads even
    -- if C_CombatText was installed after event-injector loaded.
    C_CombatText = C_CombatText or {}
    local base_ct = C_CombatText.GetCurrentEventInfo
    C_CombatText.GetCurrentEventInfo = function()
        if pending_event_data then
            local e = pending_event_data
            pending_event_data = nil
            return e.data, e.a2, e.a3
        end
        if base_ct then return base_ct() end
        return nil
    end

    local up = unpack or table.unpack
    local fired = 0
    local events = capture.events
    if type(events) ~= "table" then return 0 end

    for _, ev in ipairs(events) do
        if type(ev) == "table" and type(ev.event) == "string" then
            local secret_set = {}
            if type(ev.secretFields) == "table" then
                for _, fp in ipairs(ev.secretFields) do secret_set[fp] = true end
            end

            local restores = sim_install_api_map(ev.apis)

            if type(ev.combatText) == "table" then
                local ct = ev.combatText
                pending_event_data = {
                    data = sim_mark_value(ct.data, secret_set["combatText.data"] == true),
                    a2   = sim_mark_value(ct.a2,   secret_set["combatText.a2"] == true),
                    a3   = sim_mark_value(ct.a3,   secret_set["combatText.a3"] == true),
                }
            else
                pending_event_data = nil
            end

            local call_args = {}
            local arg_count = 0
            if type(ev.args) == "table" then
                arg_count = ev.args.n or #ev.args
                for i = 1, arg_count do
                    local key = "args." .. tostring(i)
                    call_args[i] = sim_mark_value(ev.args[i], secret_set[key] == true)
                end
            end

            fired = fired + sim_fire_event(ev.event, up(call_args, 1, arg_count))

            if type(ev.ticks) == "number" and ev.ticks > 0 and sim_tick_onupdate then
                sim_tick_onupdate(ev.ticks)
            end

            for i = #restores, 1, -1 do restores[i]() end
        end
    end

    return fired
end
