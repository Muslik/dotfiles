local options = {
  scrolloff = 8,
  autowrite = true,
  mouse = 'a',
  writebackup = false,
  number = true,
  relativenumber = true,
  sessionoptions = 'tabpages,globals',
  shiftwidth = 2,
  tabstop = 2,
  expandtab = true,
  pumheight = 12,
  cursorline = true,
  ignorecase = true,
  smartcase = true,
  swapfile = false,
  showcmd = false,
  undofile = true,
  updatetime = 750,
  signcolumn = 'yes',
  clipboard = 'unnamedplus',
  splitright = true,
  splitbelow = true,
  completeopt = 'menuone,noselect',
  foldmethod = 'expr',
  foldexpr = 'v:lua.vim.treesitter.foldexpr()',
  foldenable = false,
}

for name, value in pairs(options) do
  vim.opt[name] = value
end
