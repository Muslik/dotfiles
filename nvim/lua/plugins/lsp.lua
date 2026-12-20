return {
  { 'mason-org/mason.nvim', lazy = false, opts = {} },
  {
    'neovim/nvim-lspconfig',
    lazy = false,
    dependencies = { 'mason-org/mason.nvim', 'hrsh7th/cmp-nvim-lsp' },
    config = function()
      require('lsp')
    end,
  },
  { 'b0o/SchemaStore.nvim', lazy = true },
}
