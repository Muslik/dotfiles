require('which-key').add({ { '<leader>L', group = 'Rust', buffer = 0 } })

local function map(lhs, rhs, desc)
  vim.keymap.set('n', lhs, rhs, { buffer = true, desc = desc })
end

map('<leader>Lh', function()
  vim.lsp.inlay_hint.enable(true, { bufnr = 0 })
end, 'Enable hints')
map('<leader>LH', function()
  vim.lsp.inlay_hint.enable(false, { bufnr = 0 })
end, 'Disable hints')
map('<leader>Ll', vim.lsp.codelens.run, 'Run CodeLens')
map('<leader>Lt', function()
  require('terminals').cargo_test()
end, 'Cargo test')
map('<leader>LR', '<cmd>RustReloadWorkspace<cr>', 'Reload workspace')
