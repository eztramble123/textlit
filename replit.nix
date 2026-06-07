# Pins Node 24, which Textlit relies on for native TypeScript execution
# (run/test .ts directly, no build step) and the global fetch/Web APIs used by
# the Sendblue client and MCP adapter.
{ pkgs }: {
  deps = [
    pkgs.nodejs_24
  ];
}
