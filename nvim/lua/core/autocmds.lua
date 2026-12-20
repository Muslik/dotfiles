local api = vim.api
local group = api.nvim_create_augroup('core', { clear = true })

api.nvim_create_autocmd('BufReadPost', {
  group = group,
  desc = 'Return to the last cursor position',
  callback = function(args)
    local mark = api.nvim_buf_get_mark(args.buf, '"')
    if mark[1] > 0 and mark[1] <= api.nvim_buf_line_count(args.buf) then
      pcall(api.nvim_win_set_cursor, 0, mark)
    end
  end,
})

api.nvim_create_autocmd('FileType', {
  group = group,
  pattern = { 'qf', 'help', 'man', 'checkhealth', 'spectre_panel', 'fugitive', 'fugitiveblame' },
  desc = 'Close helper windows with q',
  callback = function(args)
    vim.bo[args.buf].buflisted = false
    vim.keymap.set('n', 'q', '<cmd>close<cr>', { buffer = args.buf, silent = true })
  end,
})

api.nvim_create_autocmd('FileType', {
  group = group,
  desc = 'Do not continue comments on a new line',
  callback = function()
    vim.opt_local.formatoptions:remove({ 'c', 'r', 'o' })
  end,
})

api.nvim_create_autocmd('TextYankPost', {
  group = group,
  callback = function()
    vim.hl.on_yank()
  end,
})

api.nvim_create_autocmd({ 'InsertLeave', 'WinEnter' }, {
  group = group,
  desc = 'Cursor line only in the active window, outside insert mode',
  callback = function()
    vim.wo.cursorline = true
  end,
})
api.nvim_create_autocmd({ 'InsertEnter', 'WinLeave' }, {
  group = group,
  callback = function()
    vim.wo.cursorline = false
  end,
})

vim.filetype.add({
  extension = { mts = 'typescript' },
  filename = {
    ['.lintstagedrc'] = 'json',
    ['.prettierrc'] = 'json',
  },
})
