local function gs(fn, ...)
  local args = { ... }
  return function()
    require('gitsigns')[fn](unpack(args))
  end
end

return {
  {
    'lewis6991/gitsigns.nvim',
    event = { 'BufReadPre', 'BufNewFile' },
    keys = {
      { '<leader>gj', gs('nav_hunk', 'next'), desc = 'Next hunk' },
      { '<leader>gk', gs('nav_hunk', 'prev'), desc = 'Prev hunk' },
      { '<leader>gl', gs('blame_line'), desc = 'Blame' },
      { '<leader>gp', gs('preview_hunk'), desc = 'Preview hunk' },
      { '<leader>gr', gs('reset_hunk'), desc = 'Reset hunk' },
      { '<leader>gR', gs('reset_buffer'), desc = 'Reset buffer' },
      { '<leader>gs', gs('stage_hunk'), desc = 'Stage / unstage hunk' },
      { '<leader>gd', '<cmd>Gitsigns diffthis HEAD<cr>', desc = 'Diff' },
    },
    opts = {
      attach_to_untracked = true,
      current_line_blame_opts = { delay = 700 },
      preview_config = { border = 'single' },
    },
  },
  { 'tpope/vim-fugitive', cmd = { 'Git', 'G', 'Gdiffsplit', 'Gread', 'Gwrite', 'GBrowse' } },
}
