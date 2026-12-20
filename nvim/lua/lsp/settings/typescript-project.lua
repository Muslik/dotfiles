local M = {}

function M.project_root(bufnr)
  local root_markers = { 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock' }
  if vim.fn.has('nvim-0.11.3') == 1 then
    root_markers = { root_markers, { '.git' } }
  else
    root_markers = vim.list_extend(root_markers, { '.git' })
  end

  local deno_root = vim.fs.root(bufnr, { 'deno.json', 'deno.jsonc' })
  local deno_lock_root = vim.fs.root(bufnr, { 'deno.lock' })
  local root = vim.fs.root(bufnr, root_markers)
  if deno_lock_root and (not root or #deno_lock_root > #root) then
    return nil
  end
  if deno_root and (not root or #deno_root >= #root) then
    return nil
  end

  return root or vim.fn.getcwd()
end

function M.local_tsc(root_dir)
  local cmd = vim.fs.joinpath(root_dir, 'node_modules/.bin/tsc')
  if vim.fn.executable(cmd) == 1 then
    return cmd
  end
end

local versions = {}

local function read_version(package_json)
  local file = io.open(package_json)
  if not file then
    return nil
  end
  local ok, package = pcall(vim.json.decode, file:read('*a'))
  file:close()
  if ok and type(package) == 'table' and package.version then
    return package.name, tonumber(package.version:match('^(%d+)'))
  end
end

local function package_version(cmd)
  local bin_dir = vim.fs.dirname(cmd)
  if vim.fs.basename(bin_dir) == '.bin' then
    local _, version = read_version(vim.fs.joinpath(vim.fs.dirname(bin_dir), 'typescript', 'package.json'))
    if version then
      return version
    end
  end

  local path = vim.uv.fs_realpath(vim.fn.exepath(cmd))
  if not path then
    return nil
  end
  for dir in vim.fs.parents(path) do
    local name, version = read_version(vim.fs.joinpath(dir, 'package.json'))
    if name == 'typescript' or (name and name:match('^@typescript/')) then
      return version
    end
  end
end

function M.major_version(cmd)
  if versions[cmd] == nil then
    versions[cmd] = package_version(cmd) or false
  end
  return versions[cmd] or nil
end

function M.supports_lsp(cmd)
  local major = M.major_version(cmd)
  return major ~= nil and major >= 7
end

function M.has_legacy_local_tsc(root_dir)
  local cmd = M.local_tsc(root_dir)
  return cmd ~= nil and not M.supports_lsp(cmd)
end

return M
