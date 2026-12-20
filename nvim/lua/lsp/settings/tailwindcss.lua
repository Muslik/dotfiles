return {
  capabilities = { workspace = { didChangeWatchedFiles = { dynamicRegistration = false } } },
  settings = {
    tailwindCSS = {
      experimental = {
        classRegex = {
          { 'cva\\(((?:[^()]|\\([^()]*\\))*)\\)', '["\'`]([^"\'`]*).*?["\'`]' },
          { 'cx\\(((?:[^()]|\\([^()]*\\))*)\\)', "(?:'|\"|`)([^']*)(?:'|\"|`)" },
        },
      },
    },
  },
}
