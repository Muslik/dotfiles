local function neotest(fn)
  return function()
    fn(require('neotest'))
  end
end

return {
  'nvim-neotest/neotest',
  dependencies = {
    'nvim-neotest/nvim-nio',
    'nvim-lua/plenary.nvim',
    'nvim-treesitter/nvim-treesitter',
    'marilari88/neotest-vitest',
  },
  cmd = 'Neotest',
  keys = {
    {
      '<leader>;tt',
      neotest(function(n)
        n.run.run({ vim.fn.expand('%'), vitestCommand = 'npx vitest -w' })
      end),
      desc = 'Run file',
    },
    { '<leader>;tr', neotest(function(n)
      n.run.run()
    end), desc = 'Run nearest' },
    { '<leader>;tT', neotest(function(n)
      n.run.run(vim.uv.cwd())
    end), desc = 'Run all' },
    { '<leader>;tl', neotest(function(n)
      n.run.run_last()
    end), desc = 'Run last' },
    { '<leader>;ts', neotest(function(n)
      n.summary.toggle()
    end), desc = 'Toggle summary' },
    {
      '<leader>;to',
      neotest(function(n)
        n.output.open({ enter = true, auto_close = true })
      end),
      desc = 'Open output',
    },
    { '<leader>;tO', neotest(function(n)
      n.output_panel.toggle()
    end), desc = 'Toggle output panel' },
    { '<leader>;tS', neotest(function(n)
      n.run.stop()
    end), desc = 'Stop' },
  },
  config = function()
    require('neotest').setup({
      adapters = {
        require('neotest-vitest')({
          filter_dir = function(name)
            return name ~= 'node_modules'
          end,
        }),
      },
    })
  end,
}
