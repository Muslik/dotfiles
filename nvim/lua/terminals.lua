local M = {}

local terminals = {}

local function toggle(name, opts)
  if not terminals[name] then
    terminals[name] = require('toggleterm.terminal').Terminal:new(opts)
  end
  terminals[name]:toggle()
end

function M.gitui()
  vim.system({ 'ssh-add', vim.fn.expand('~/.ssh/id_rsa') }):wait()
  toggle('gitui', { cmd = 'gitui' })
end

function M.node()
  toggle('node', { cmd = 'node', hidden = true })
end

function M.htop()
  toggle('htop', { cmd = 'htop', hidden = true })
end

function M.yazi()
  toggle('yazi', { cmd = 'yazi', hidden = true })
end

function M.cargo_run()
  toggle('cargo_run', { cmd = 'cargo run', hidden = true })
end

function M.cargo_test()
  toggle('cargo_test', { cmd = 'cargo test', hidden = true })
end

function M.browser_sync()
  toggle('browser_sync', {
    cmd = 'browser-sync start --server . --files .',
    hidden = true,
    on_open = function(term)
      vim.keymap.set('t', 'q', '<cmd>close<cr>', { buffer = term.bufnr, silent = true })
    end,
  })
end

return M
