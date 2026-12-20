local tbl_keys = vim.tbl_keys

local prettier = {
  formatCommand = 'npx prettier --stdin-filepath ${INPUT} || prettier --config ~/dotfiles/prettierconfig_default.yaml --stdin-filepath ${INPUT}',
  formatStdin = true,
}

local clangd = {
  formatCommand = 'clang-format -assume-filename=${INPUT} -style=file',
  formatStdin = true,
}

local rust_fmt = {
  formatCommand = 'rustfmt --emit=stdout --edition 2021',
  formatStdin = true,
}

local stylua = {
  formatCommand = 'stylua -',
  formatStdin = true,
  rootMarkers = { 'stylua.toml', '.stylua.toml' },
}

local mix_format = {
  formatCommand = 'mix format -',
  formatStdin = true,
}

local black = {
  formatCommand = 'black --quiet -',
  formatStdin = true,
}

local format_config = {
  python = { black },
  c = { clangd },
  css = { prettier },
  html = { prettier },
  javascript = { prettier },
  elixir = { mix_format },
  javascriptreact = { prettier },
  json = { prettier },
  lua = { stylua },
  markdown = { prettier },
  scss = { prettier },
  typescript = { prettier },
  typescriptreact = { prettier },
  yaml = { prettier },
  vue = { prettier },
  prisma = { prettier },
  rust = { rust_fmt },
}

return {
  init_options = { documentFormatting = true },
  root_dir = function(_, on_dir)
    on_dir(vim.fn.getcwd())
  end,
  filetypes = tbl_keys(format_config),
  settings = { languages = format_config },
}
