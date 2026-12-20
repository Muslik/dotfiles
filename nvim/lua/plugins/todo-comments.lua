return {
  'folke/todo-comments.nvim',
  event = { 'BufReadPost', 'BufNewFile' },
  dependencies = { 'nvim-lua/plenary.nvim' },
  opts = function()
    local icons = require('icons')
    return {
      keywords = {
        FIX = { icon = icons.ui.Bug, color = '#F44747', alt = { 'FIXME', 'BUG', 'FIXIT', 'ISSUE' } },
        TODO = { icon = icons.ui.Check, color = '#4FC1FF', alt = { 'TIP' } },
        HACK = { icon = icons.ui.Fire, color = '#ff8800' },
        WARN = { icon = icons.diagnostics.Warning, color = '#ff8800', alt = { 'WARNING', 'XXX' } },
        PERF = { icon = icons.ui.Dashboard, color = '#7C3AED', alt = { 'OPTIM', 'PERFORMANCE', 'OPTIMIZE' } },
        NOTE = { icon = icons.ui.Note, color = '#FFCC66', alt = { 'INFO' } },
      },
      highlight = { before = '', keyword = 'wide', after = 'fg' },
    }
  end,
}
