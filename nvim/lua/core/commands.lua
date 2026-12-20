local command = vim.api.nvim_create_user_command

command('Postman', 'tabnew http.http', {})
command('JsonF', '%!jq .', {})
command('LspToggleAutoFormat', function()
  require('lsp.format').toggle()
end, {})
