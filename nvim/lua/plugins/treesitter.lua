local function is_big_file(buf)
  local ok, stats = pcall(vim.uv.fs_stat, vim.api.nvim_buf_get_name(buf))
  return ok and stats and stats.size > 100 * 1024
end

return {
  {
    'nvim-treesitter/nvim-treesitter',
    branch = 'master',
    lazy = false,
    build = ':TSUpdate',
    main = 'nvim-treesitter.configs',
    opts = {
      ensure_installed = {
        'bash',
        'c',
        'css',
        'eex',
        'elixir',
        'erlang',
        'html',
        'javascript',
        'json',
        'lua',
        'make',
        'python',
        'rust',
        'tsx',
        'typescript',
        'yaml',
      },
      ignore_install = { 'phpdoc', 'comment' },
      indent = { enable = true, disable = { 'html', 'css' } },
      highlight = {
        enable = true,
        disable = function(lang, buf)
          return lang == 'latex' or is_big_file(buf)
        end,
      },
    },
  },
  {
    'windwp/nvim-ts-autotag',
    event = { 'BufReadPre', 'BufNewFile' },
    opts = {
      opts = {
        enable_close = true,
        enable_rename = true,
        enable_close_on_slash = false,
      },
    },
  },
}
