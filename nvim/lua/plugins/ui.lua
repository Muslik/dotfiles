return {
  { 'nvim-tree/nvim-web-devicons', lazy = true, opts = {} },
  { 'MunifTanjim/nui.nvim', lazy = true },
  { 'nvim-lua/plenary.nvim', lazy = true },
  {
    'folke/noice.nvim',
    event = 'VeryLazy',
    dependencies = { 'MunifTanjim/nui.nvim' },
    opts = {
      lsp = {
        override = {
          ['vim.lsp.util.convert_input_to_markdown_lines'] = true,
          ['vim.lsp.util.stylize_markdown'] = true,
          ['cmp.entry.get_documentation'] = true,
        },
      },
      presets = {
        bottom_search = true,
        command_palette = true,
        long_message_to_split = true,
        lsp_doc_border = true,
      },
      routes = {
        { filter = { event = 'notify', find = 'No information available' }, opts = { skip = true } },
      },
    },
  },
  {
    'lukas-reineke/indent-blankline.nvim',
    main = 'ibl',
    event = { 'BufReadPost', 'BufNewFile' },
    opts = {
      scope = { enabled = false },
      exclude = {
        filetypes = { 'dashboard', 'Trouble', 'lazy' },
        buftypes = { 'terminal', 'nofile' },
      },
    },
  },
  {
    'RRethy/vim-illuminate',
    event = { 'BufReadPost', 'BufNewFile' },
    config = function()
      require('illuminate').configure({ filetypes_denylist = { 'dashboard', 'neo-tree' } })
    end,
  },
  {
    'folke/zen-mode.nvim',
    cmd = 'ZenMode',
    keys = { { '<leader>z', '<cmd>ZenMode<cr>', desc = 'Zen' } },
    opts = {
      window = {
        backdrop = 1,
        width = 0.6,
        options = { signcolumn = 'no', number = false, relativenumber = false },
      },
      plugins = {
        gitsigns = { enabled = false },
        tmux = { enabled = true },
      },
    },
  },
  {
    'norcalli/nvim-colorizer.lua',
    ft = { 'css', 'scss', 'sass', 'html' },
    config = function()
      require('colorizer').setup({ 'css', 'scss', 'sass', 'html' }, {
        RGB = true,
        RRGGBB = true,
        names = false,
        RRGGBBAA = true,
        rgb_fn = true,
        hsl_fn = true,
        mode = 'background',
      })
    end,
  },
}
