local function hop_char(direction, offset)
  return function()
    local hint = require('hop.hint')
    require('hop').hint_char1({
      direction = hint.HintDirection[direction],
      current_line_only = true,
      hint_offset = offset,
    })
  end
end

local emmet_filetypes =
  { 'html', 'css', 'scss', 'javascript', 'javascriptreact', 'typescript', 'typescriptreact', 'vue' }

return {
  {
    'ghillb/cybu.nvim',
    keys = {
      { '<C-k>', '<Plug>(CybuPrev)', desc = 'Previous buffer' },
      { '<C-j>', '<Plug>(CybuNext)', desc = 'Next buffer' },
    },
    opts = {
      position = { relative_to = 'win', anchor = 'topright' },
      display_time = 1750,
      style = {
        path = 'relative',
        border = 'rounded',
        separator = ' ',
        prefix = '…',
        padding = 1,
        hide_buffer_id = true,
        devicons = { enabled = true, colored = true },
      },
    },
  },
  {
    'christianchiarulli/hop.nvim',
    keys = {
      { 'zz', '<cmd>HopWordCurrentLine<cr>', mode = { 'n', 'x', 'o' }, desc = 'Hop word in line' },
      { 'Z', '<cmd>HopPattern<cr>', mode = { 'n', 'x', 'o' }, desc = 'Hop pattern' },
      { 'f', hop_char('AFTER_CURSOR'), mode = { 'n', 'o' } },
      { 'F', hop_char('BEFORE_CURSOR'), mode = { 'n', 'o' } },
      { 't', hop_char('AFTER_CURSOR', -1), mode = { 'n', 'o' } },
      { 'T', hop_char('BEFORE_CURSOR', 1), mode = { 'n', 'o' } },
    },
    opts = {},
  },
  {
    'ThePrimeagen/harpoon',
    branch = 'harpoon2',
    keys = function()
      local function list()
        return require('harpoon'):list()
      end
      return {
        {
          '<leader>a',
          function()
            list():add()
          end,
          desc = 'Harpoon file',
        },
        {
          '<C-e>',
          function()
            require('harpoon').ui:toggle_quick_menu(list())
          end,
          desc = 'Harpoon menu',
        },
        {
          '<C-h>',
          function()
            list():select(1)
          end,
          desc = 'Harpoon 1',
        },
        {
          '<C-g>',
          function()
            list():select(2)
          end,
          desc = 'Harpoon 2',
        },
        {
          '<C-n>',
          function()
            list():select(3)
          end,
          desc = 'Harpoon 3',
        },
        {
          '<C-s>',
          function()
            list():select(4)
          end,
          desc = 'Harpoon 4',
        },
        {
          '<C-S-P>',
          function()
            list():prev()
          end,
          desc = 'Harpoon previous',
        },
        {
          '<C-S-N>',
          function()
            list():next()
          end,
          desc = 'Harpoon next',
        },
      }
    end,
    config = function()
      require('harpoon'):setup()
    end,
  },
  {
    'windwp/nvim-autopairs',
    event = 'InsertEnter',
    opts = {
      check_ts = true,
      fast_wrap = {},
      disable_filetype = { 'TelescopePrompt', 'spectre_panel' },
    },
  },
  {
    'abecodes/tabout.nvim',
    event = 'InsertEnter',
    dependencies = { 'nvim-treesitter/nvim-treesitter', 'hrsh7th/nvim-cmp' },
    opts = {
      tabkey = '<Tab>',
      backwards_tabkey = '<S-Tab>',
      act_as_tab = true,
      act_as_shift_tab = false,
      default_tab = '',
      default_shift_tab = '<C-d>',
      enable_backwards = false,
      completion = true,
      ignore_beginning = false,
      exclude = { 'markdown' },
    },
  },
  { 'tpope/vim-surround', event = 'VeryLazy' },
  {
    'JoosepAlviste/nvim-ts-context-commentstring',
    event = { 'BufReadPost', 'BufNewFile' },
    config = function()
      require('ts_context_commentstring').setup({ enable_autocmd = false })
      local get_option = vim.filetype.get_option
      vim.filetype.get_option = function(filetype, option)
        if option == 'commentstring' then
          return require('ts_context_commentstring.internal').calculate_commentstring() or get_option(filetype, option)
        end
        return get_option(filetype, option)
      end
    end,
  },
  {
    'mattn/emmet-vim',
    ft = emmet_filetypes,
    init = function()
      vim.g.user_emmet_install_global = 0
      vim.api.nvim_create_autocmd('FileType', {
        pattern = emmet_filetypes,
        callback = function()
          if vim.fn.exists(':EmmetInstall') == 2 then
            vim.cmd('EmmetInstall')
          end
        end,
      })
      vim.g.user_emmet_settings = { javascript = { extends = 'jsx' } }
      vim.g.user_emmet_complete_tag = 1
      vim.g.html_indent_style1 = 'inc'
      vim.g.html_indent_script1 = 'inc'
      vim.g.html_indent_autotags = 'html'
    end,
  },
  {
    'nvim-pack/nvim-spectre',
    keys = {
      {
        '<leader>rr',
        function()
          require('spectre').open()
        end,
        desc = 'Replace',
      },
      {
        '<leader>rf',
        function()
          require('spectre').open_file_search()
        end,
        desc = 'Replace in buffer',
      },
      {
        '<leader>rw',
        function()
          require('spectre').open_visual({ select_word = true })
        end,
        desc = 'Replace word',
      },
    },
  },
  {
    'folke/trouble.nvim',
    cmd = 'Trouble',
    keys = { { '<leader>ld', '<cmd>Trouble diagnostics<cr>', desc = 'Diagnostics' } },
    opts = {},
  },
  { 'kevinhwang91/nvim-bqf', ft = 'qf' },
  {
    'iamcco/markdown-preview.nvim',
    cmd = { 'MarkdownPreview', 'MarkdownPreviewToggle', 'MarkdownPreviewStop' },
    ft = 'markdown',
    build = 'cd app && npm install',
  },
}
