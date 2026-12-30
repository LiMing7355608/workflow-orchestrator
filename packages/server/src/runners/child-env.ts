// Each CLI worker owns its own session. The desktop parent's
// runtime pipes and Windows provisioning handles cannot be reused here.
const parentBindings = new Set([
  'CODEX_APP_RUNTIME_CLI_PATH',
  'CODEX_APP_TOOLS_PIPE_PATH',
  'CODEX_WINDOWS_REGISTERED_CORE',
  'CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY',
  'CODEX_MCP_PARENT_BINDING',
  'CODEX_MCP_PARENT_PID',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'CODEX_TOOL_CALL_ID',
  'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
]);

export function cliChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const child = { ...env };
  for (const key of Object.keys(child)) {
    if (parentBindings.has(key.toUpperCase())) delete child[key];
  }
  return child;
}
