local M = {}

function M.is_buffer_empty()
  return vim.fn.expand('%:t') == ''
end

function M.split(str, sep)
  sep = sep or '%s'
  local parts = {}
  for part in string.gmatch(str, '([^' .. sep .. ']+)') do
    table.insert(parts, part)
  end
  return parts
end

function M.slice(tbl, first, last, step)
  local sliced = {}
  for i = first or 1, last or #tbl, step or 1 do
    sliced[#sliced + 1] = tbl[i]
  end
  return sliced
end

function M.capture(command)
  local handle = io.popen(command)
  if not handle then
    return nil
  end
  local output = handle:read('*a')
  handle:close()
  if output == '' then
    return nil
  end
  return output
end

function M.match(str, pattern)
  return str:match(pattern) ~= nil
end

return M
