return {
  {
    'rose-pine/neovim',
    name = 'rose-pine',
    lazy = false,
    priority = 1000,
    config = function()
      vim.cmd.colorscheme('rose-pine')
      for _, group in ipairs({
        'DiagnosticWarn',
        'DiagnosticError',
        'DiagnosticHint',
        'DiagnosticInfo',
        'Todo',
        'Pmenu',
      }) do
        vim.api.nvim_set_hl(
          0,
          group,
          vim.tbl_extend('force', vim.api.nvim_get_hl(0, { name = group, link = false }), { bg = 'none' })
        )
      end
      vim.api.nvim_set_hl(0, 'NeoTreeTitleBar', { bg = '#96cdfb', fg = '#000000' })
    end,
  },
  {
    'catppuccin/nvim',
    name = 'catppuccin',
    lazy = true,
    opts = {
      integrations = {
        cmp = true,
        gitsigns = true,
        harpoon = true,
        indent_blankline = { enabled = true, scope_color = 'mocha', colored_indent_levels = false },
        mason = true,
        native_lsp = { enabled = true },
        noice = true,
        telescope = true,
        treesitter = true,
      },
    },
  },
  { 'folke/tokyonight.nvim', lazy = true },
  { 'oxfist/night-owl.nvim', lazy = true },
  { 'craftzdog/solarized-osaka.nvim', lazy = true },
}
