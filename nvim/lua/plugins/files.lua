return {
  {
    'nvim-neo-tree/neo-tree.nvim',
    cmd = 'Neotree',
    keys = { { '<leader>n', '<cmd>Neotree toggle reveal<cr>', desc = 'Explorer' } },
    dependencies = {
      'nvim-lua/plenary.nvim',
      'nvim-tree/nvim-web-devicons',
      'MunifTanjim/nui.nvim',
      's1n7ax/nvim-window-picker',
    },
    opts = {
      default_component_configs = {
        name = {
          trailing_slash = true,
          use_git_status_colors = true,
          highlight = 'NeoTreeFileName',
        },
        icon = {
          folder_closed = '',
          folder_open = ' ',
          folder_empty = '',
          folder_empty_open = ' ',
        },
        git_status = {
          symbols = {
            -- Change type
            added = ' ',
            deleted = ' ',
            modified = ' ',
            renamed = ' ',
            -- Status type
            untracked = ' ',
            ignored = ' ',
            unstaged = ' ',
            staged = ' ',
            conflict = ' ',
          },
        },
      },
      filesystem = {
        bind_to_cwd = false,
        components = {
          icon = function(config, node)
            local icon = config.default or ' '
            local padding = config.padding or '  '
            local highlight = config.highlight

            if node.type == 'directory' then
              if node:is_expanded() then
                icon = config.folder_open or '-'
              else
                icon = config.folder_closed or '+'
              end
            elseif node.type == 'file' then
              local success, web_devicons = pcall(require, 'nvim-web-devicons')
              if success then
                local devicon, hl = web_devicons.get_icon(node.name, node.ext)
                icon = devicon or icon
                highlight = hl or highlight
              end
            end

            return {
              text = icon .. padding,
              highlight = highlight,
            }
          end,
        },
        filtered_items = {
          visible = false,
          hide_dotfiles = false,
          hide_gitignored = false,
          never_show = {
            '.DS_Store',
            '.git',
          },
        },
      },
      window = {
        position = 'float',
        mappings = {
          ['<space>'] = false,
          ['S'] = 'split_with_window_picker',
          ['s'] = 'vsplit_with_window_picker',
        },
      },
    },
  },
  {
    's1n7ax/nvim-window-picker',
    lazy = true,
    opts = {
      filter_rules = {
        include_current_win = false,
        autoselect_one = true,
        bo = {
          filetype = { 'neo-tree', 'neo-tree-popup', 'notify', 'quickfix' },
          buftype = { 'terminal' },
        },
      },
    },
  },
  {
    'stevearc/oil.nvim',
    lazy = false,
    dependencies = { { 'nvim-mini/mini.icons', opts = {} } },
    opts = {},
  },
}
