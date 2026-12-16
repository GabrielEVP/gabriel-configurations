return {
  {
    "neovim/nvim-lspconfig",
    opts = function(_, opts)
      local keys = opts.servers["*"].keys
      for index = #keys, 1, -1 do
        if keys[index][1] == "<leader>cc" then
          table.remove(keys, index)
        end
      end
    end,
  },
}
