return {
  'DrKJeff16/project.nvim',
  lazy = false,
  opts = {
    lsp = { enabled = false },
    patterns = { '.git', '_darcs', '.hg', '.bzr', '.svn', 'Makefile' },
    silent_chdir = true,
  },
}
