local function builtin(picker, theme, theme_opts)
  return function()
    local opts = theme and require('telescope.themes')[theme](theme_opts or {}) or {}
    require('telescope.builtin')[picker](opts)
  end
end

return {
  'nvim-telescope/telescope.nvim',
  cmd = 'Telescope',
  dependencies = {
    'nvim-lua/plenary.nvim',
    { 'nvim-telescope/telescope-fzf-native.nvim', build = 'make' },
    'nvim-telescope/telescope-live-grep-args.nvim',
    'nvim-telescope/telescope-node-modules.nvim',
    'nvim-telescope/telescope-ui-select.nvim',
    { 'dhruvmanila/browser-bookmarks.nvim', opts = { selected_browser = 'chrome', full_path = false } },
  },
  init = function()
    local select = vim.ui.select
    vim.ui.select = function(...)
      vim.ui.select = select
      require('lazy').load({ plugins = { 'telescope.nvim' } })
      return vim.ui.select(...)
    end
  end,
  keys = {
    {
      '<leader>ff',
      builtin('find_files', 'get_dropdown', { path_display = { 'truncate' }, previewer = true }),
      desc = 'Find files',
    },
    {
      '<leader>fg',
      builtin('git_files', 'get_dropdown', { path_display = { 'full' }, previewer = false }),
      desc = 'Git files',
    },
    { '<leader>fb', builtin('buffers', 'get_dropdown', { previewer = false }), desc = 'Buffers' },
    { '<leader>ft', builtin('live_grep', 'get_ivy'), desc = 'Find text' },
    {
      '<leader>fT',
      function()
        require('telescope').extensions.live_grep_args.live_grep_args(require('telescope.themes').get_ivy())
      end,
      desc = 'Find text with args',
    },
    {
      '<leader>fn',
      function()
        require('telescope').extensions.node_modules.list(
          require('telescope.themes').get_dropdown({ previewer = false })
        )
      end,
      desc = 'Node modules',
    },
    { '<leader>fC', '<cmd>Telescope commands<cr>', desc = 'Commands' },
    { '<leader>fM', '<cmd>Telescope man_pages<cr>', desc = 'Man pages' },
    { '<leader>fR', '<cmd>Telescope registers<cr>', desc = 'Registers' },
    { '<leader>fc', '<cmd>Telescope colorscheme enable_preview=true<cr>', desc = 'Colorscheme' },
    { '<leader>fh', '<cmd>Telescope help_tags<cr>', desc = 'Help' },
    { '<leader>fk', '<cmd>Telescope keymaps<cr>', desc = 'Keymaps' },
    { '<leader>fl', '<cmd>Telescope resume<cr>', desc = 'Last search' },
    { '<leader>fp', '<cmd>Telescope projects<cr>', desc = 'Projects' },
    { '<leader>fr', '<cmd>Telescope oldfiles<cr>', desc = 'Recent files' },
    { '<leader>Bb', '<cmd>Telescope bookmarks<cr>', desc = 'Browser bookmarks' },
    { '<leader>gb', '<cmd>Telescope git_branches<cr>', desc = 'Checkout branch' },
    { '<leader>gc', '<cmd>Telescope git_commits<cr>', desc = 'Checkout commit' },
    { '<leader>go', '<cmd>Telescope git_status<cr>', desc = 'Changed files' },
    { '<leader>ls', '<cmd>Telescope lsp_document_symbols<cr>', desc = 'Document symbols' },
  },
  config = function()
    local telescope = require('telescope')
    local actions = require('telescope.actions')

    telescope.setup({
      defaults = {
        path_display = { 'smart' },
        file_ignore_patterns = { 'node_modules', '^.git/' },
        prompt_prefix = '   ',
        mappings = {
          i = {
            ['<C-j>'] = actions.move_selection_next,
            ['<C-k>'] = actions.move_selection_previous,
            ['<C-d>'] = actions.delete_buffer,
          },
          n = {
            ['<C-d>'] = actions.delete_buffer,
            ['?'] = require('telescope.actions.layout').toggle_preview,
          },
        },
      },
      pickers = {
        oldfiles = { cwd_only = true },
        find_files = { hidden = true, theme = 'dropdown', previewer = true },
      },
      extensions = {
        ['ui-select'] = { require('telescope.themes').get_dropdown() },
        fzf = { override_file_sorter = false },
      },
    })

    for _, extension in ipairs({ 'ui-select', 'fzf', 'live_grep_args', 'node_modules', 'projects', 'bookmarks' }) do
      telescope.load_extension(extension)
    end
  end,
}
