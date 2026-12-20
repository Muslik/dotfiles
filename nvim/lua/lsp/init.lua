local icons = require('icons')

local servers = {
  'clangd',
  'cssls',
  'bashls',
  'cssmodules_ls',
  'dockerls',
  'efm',
  'eslint',
  'elixirls',
  'html',
  'jsonls',
  'rust_analyzer',
  'lua_ls',
  'prismals',
  'tailwindcss',
  'ts_ls',
  'tsc',
  'astro',
  'vue_ls',
  'pyright',
  'yamlls',
}

local settings = {
  clangd = 'lsp.settings.clangd',
  cssls = 'lsp.settings.cssls',
  cssmodules_ls = 'lsp.settings.cssmodules-ls',
  efm = 'lsp.settings.efm-ls',
  eslint = 'lsp.settings.eslint',
  jsonls = 'lsp.settings.jsonls',
  lua_ls = 'lsp.settings.sumneko-lua',
  pyright = 'lsp.settings.pyright',
  rust_analyzer = 'lsp.settings.rust',
  tailwindcss = 'lsp.settings.tailwindcss',
  ts_ls = 'lsp.settings.ts_ls',
  tsc = 'lsp.settings.tsc',
}

local capabilities = vim.lsp.protocol.make_client_capabilities()
capabilities.workspace.didChangeWatchedFiles.dynamicRegistration = false
capabilities = require('cmp_nvim_lsp').default_capabilities(capabilities)

vim.lsp.config('*', { capabilities = capabilities })
vim.lsp.config('html', { filetypes = { 'html', 'vue' } })

for _, server in ipairs(servers) do
  if settings[server] then
    vim.lsp.config(server, require(settings[server]))
  end
end
vim.lsp.enable(servers)

vim.api.nvim_create_autocmd('LspAttach', {
  group = vim.api.nvim_create_augroup('lsp_attach', { clear = true }),
  desc = 'Only efm formats',
  callback = function(args)
    local client = vim.lsp.get_client_by_id(args.data.client_id)
    if client and client.name ~= 'efm' then
      client.server_capabilities.documentFormattingProvider = false
    end
  end,
})

local severity = vim.diagnostic.severity
vim.diagnostic.config({
  virtual_text = false,
  update_in_insert = true,
  underline = true,
  severity_sort = true,
  signs = {
    text = {
      [severity.ERROR] = icons.diagnostics.Error,
      [severity.WARN] = icons.diagnostics.Warning,
      [severity.HINT] = icons.diagnostics.Hint,
      [severity.INFO] = icons.diagnostics.Information,
    },
    numhl = {
      [severity.ERROR] = 'DiagnosticSignError',
      [severity.WARN] = 'DiagnosticSignWarn',
      [severity.HINT] = 'DiagnosticSignHint',
      [severity.INFO] = 'DiagnosticSignInfo',
    },
  },
  float = {
    border = 'rounded',
    source = true,
    header = '',
    prefix = '',
  },
})
