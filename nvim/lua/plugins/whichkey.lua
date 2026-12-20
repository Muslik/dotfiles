return {
  'folke/which-key.nvim',
  event = 'VeryLazy',
  opts = {
    plugins = {
      presets = {
        operators = false,
        motions = false,
        text_objects = false,
        z = false,
      },
    },
    icons = {
      breadcrumb = '»',
      separator = '➜ ',
      group = '+',
    },
    win = {
      border = 'rounded',
      padding = { 2, 2 },
    },
    layout = {
      width = { min = 20, max = 50 },
      spacing = 3,
    },
    show_help = false,
    spec = {
      { '<leader>;t', group = 'Neotest' },
      { '<leader>B', group = 'Browse' },
      { '<leader>e', group = 'Edit' },
      { '<leader>f', group = 'Find' },
      { '<leader>g', group = 'Git' },
      { '<leader>l', group = 'LSP' },
      { '<leader>p', group = 'Plugins' },
      { '<leader>r', group = 'Replace' },
      { '<leader>t', group = 'Terminal' },
    },
  },
}
