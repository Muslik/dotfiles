local ls = require('luasnip')
local s = ls.snippet
local t = ls.text_node
local i = ls.insert_node
local f = ls.function_node

local function arrow(name, async)
  return s(name, {
    t('const '),
    i(1, 'name'),
    t(async and ' = async (' or ' = ('),
    i(2, 'args'),
    t({ ') => {', '\t' }),
    i(0),
    t({ '', '}' }),
  })
end

local functions = { arrow('acf', true), arrow('cf', false) }

ls.add_snippets('typescript', functions)
ls.add_snippets('typescriptreact', functions)
ls.add_snippets('typescriptreact', {
  s('rfc', {
    t({ "import React from 'react';", '', 'type Props = {}', '', 'export const ' }),
    i(1, 'Component'),
    t(' = ({'),
    i(2),
    t({ '}: Props) => {', '\t' }),
    i(3),
    t({ '', '\treturn <div>' }),
    f(function(args)
      return args[1][1]
    end, { 1 }),
    t({ '</div>', '}' }),
  }),
})
