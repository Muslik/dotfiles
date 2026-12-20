local function term(name)
  return function()
    require('terminals')[name]()
  end
end

return {
  'akinsho/toggleterm.nvim',
  cmd = { 'ToggleTerm', 'TermExec' },
  keys = {
    { '<C-t>', desc = 'Terminal' },
    { '<leader>t1', '<cmd>1ToggleTerm<cr>', desc = 'Terminal 1' },
    { '<leader>t2', '<cmd>2ToggleTerm<cr>', desc = 'Terminal 2' },
    { '<leader>t3', '<cmd>3ToggleTerm<cr>', desc = 'Terminal 3' },
    { '<leader>t4', '<cmd>4ToggleTerm<cr>', desc = 'Terminal 4' },
    { '<leader>tg', term('gitui'), desc = 'GitUI' },
    { '<leader>th', term('htop'), desc = 'Htop' },
    { '<leader>tn', term('node'), desc = 'Node' },
    { '<leader>tr', term('yazi'), desc = 'Yazi' },
  },
  opts = {
    size = 20,
    open_mapping = '<C-t>',
    autochdir = true,
    direction = 'float',
    insert_mappings = false,
    float_opts = {
      border = 'curved',
      highlights = { border = 'Normal', background = 'Normal' },
    },
  },
}
