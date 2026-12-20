local M = {}

local group = vim.api.nvim_create_augroup('format_on_save', { clear = true })
local enabled = false

function M.toggle()
  enabled = not enabled
  vim.api.nvim_clear_autocmds({ group = group })
  if enabled then
    vim.api.nvim_create_autocmd('BufWritePre', {
      group = group,
      callback = function(args)
        vim.lsp.buf.format({ bufnr = args.buf })
      end,
    })
  end
  vim.notify(enabled and 'Enabled format on save' or 'Disabled format on save')
end

return M
