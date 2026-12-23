-- Single-RPC in-server snapshot for workers/sheet.ts (/api/sheet and /api/sheet/needs).
-- Replaces 20-45 parallel `rex api call` / `rex capture` subprocesses per poll with one in-server Lua pass:
-- reads session.view, session.list_blocks, hosts.list, and each terminal block's size, program_status, process,
-- ports, and formatted text (for mode="full", or active window only for mode="needs").
local TERM = "com.superlogical.terminal"
local MAX_TEXT = 900000
local ACTIVE_AREA = { from = { tag = "active", x = 0, y = 0 } }
local sid = rex.session_id
local mode = (rex.args and rex.args.mode) or "full"

local okv, view = pcall(rex.call, "session.view", { session_id = sid })
if not okv or not view then
  print(rex.json.encode({ error = "no_view" }))
  return
end

local function is_idle_agent(st)
  if not st or not st.records then return false end
  for _, r in ipairs(st.records) do
    if not r.id then return r.state == "idle" and r.kind == "agent" end
  end
  return false
end

if mode == "needs" then
  local active = nil
  for _, w in ipairs(view.windows or {}) do
    if w.window_id == view.active_window_id then active = w; break end
  end
  active = active or (view.windows and view.windows[1])
  local okl, list = pcall(rex.call, "session.list_blocks", { session_id = sid })
  local blocks = {}
  if active then
    local aid = active.window_id
    for _, b in ipairs((okl and list and list.blocks) or {}) do
      if b.window_id == aid then
        local id = b.block_id
        local ok1, st = pcall(rex.block.call, TERM, "program_status", { block_id = id })
        local ok2, pr = pcall(rex.block.call, TERM, "process", { block_id = id })
        local tx = nil
        if ok1 and is_idle_agent(st) then
          local ok3, r = pcall(rex.block.call, TERM, "format", { block_id = id, format = "text", unwrap = true, trim = true, area = ACTIVE_AREA, max_bytes = MAX_TEXT })
          if ok3 and r then tx = r.content end
        end
        blocks[id] = { status = ok1 and st or nil, proc = ok2 and pr or nil, text = tx }
      end
    end
  end
  print(rex.json.encode({ view = view, blocks = blocks }))
  return
end

local okl, list = pcall(rex.call, "session.list_blocks", { session_id = sid })
local okh, hosts = pcall(rex.call, "hosts.list", {})
local seen, blocks, tunnels = {}, {}, {}
local function safe_resume(res)
  if not res or type(res.records) ~= "table" or #res.records == 0 then return nil end
  local pick = res.records[1]
  for _, r in ipairs(res.records) do if r.chosen then pick = r; break end end
  return {
    program = pick.program,
    rule = pick.rule,
    trusted = pick.trusted or nil,
    chosen = pick.chosen or nil,
    source = pick.source,
    untrusted_reason = pick.untrusted_reason,
    cwd = pick.cwd,
  }
end
local function inspect(id, creator)
  if seen[id] then return end
  seen[id] = true
  if creator == "com.superlogical.tunnel" then
    local okt, info = pcall(rex.block.call, "com.superlogical.tunnel", "info", { block_id = id })
    if okt and info then tunnels[id] = info end
    return
  end
  if creator and creator ~= TERM then return end
  local ok1, sz = pcall(rex.block.call, TERM, "size", { block_id = id })
  local ok2, st = pcall(rex.block.call, TERM, "program_status", { block_id = id })
  local ok3, pr = pcall(rex.block.call, TERM, "process", { block_id = id })
  local ok4, pt = pcall(rex.block.call, TERM, "ports", { block_id = id })
  local ok5, tx = pcall(rex.block.call, TERM, "format", { block_id = id, format = "text", unwrap = true, trim = true, area = ACTIVE_AREA, max_bytes = MAX_TEXT })
  local ok6, rs = pcall(rex.block.call, TERM, "program_resume_records", { block_id = id })
  blocks[id] = {
    size = ok1 and sz or nil,
    status = ok2 and st or nil,
    proc = ok3 and pr or nil,
    ports = (ok4 and pt and pt.ports) or nil,
    resume = ok6 and safe_resume(rs) or nil,
    text = (ok5 and tx and tx.content) or nil,
  }
end
for _, b in ipairs((okl and list and list.blocks) or {}) do inspect(b.block_id, b.creator_name) end
for _, w in ipairs(view.windows or {}) do
  for _, b in ipairs(w.blocks or {}) do inspect(b.block_id) end
end
print(rex.json.encode({
  view = view,
  list = okl and list or nil,
  hosts = (okh and hosts and hosts.hosts) or {},
  tunnels = tunnels,
  blocks = blocks,
}))
