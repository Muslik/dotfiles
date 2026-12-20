require('which-key').add({ { '<leader>L', group = 'HTML', buffer = 0 } })

vim.keymap.set('n', '<leader>Lb', function()
  require('terminals').browser_sync()
end, { buffer = true, desc = 'Start local server' })
