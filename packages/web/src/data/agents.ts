import type { AgentProfile } from '../types/agent';

/**
 * 主流 CLI Agent 预设。
 *
 * 参数一律来自各平台官方文档；`availability: 'ready'` 的语义严格限定为
 * 「在本机真的跑通过」，查了文档但没装、没跑过的一律不标 ready。
 *
 * 刻意不收录自研玩具型 Agent：编排器只接用户本来就信任的模型工具，
 * 而不是再造一个需要自己维护的 Agent 循环。
 *
 * 权限映射与续跑参数走与厂商无关的抽象：
 * 编排器只认四档权限，各平台自己翻译成原生开关。
 */
export const seedAgents: AgentProfile[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    vendor: 'Anthropic',
    logo: '/logos/claude.svg',
    launch: {
      bin: 'claude',
      args: [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--allowedTools',
        'Read,Glob,Grep,LS',
      ],
      stdin: true,
      parser: 'claude-stream-json',
      modelArgs: ['--model', '{model}'],
    },
    capabilities: {
      streaming: true,
      structured: true,
      resume: true,
      tools: true,
    },
    availability: 'ready',
    enabled: true,
    permissionArgs: {
      default: ['--permission-mode', 'plan'],
      'accept-edits': ['--permission-mode', 'acceptEdits'],
      auto: ['--permission-mode', 'auto'],
      'bypass-permissions': ['--permission-mode', 'bypassPermissions'],
    },
    session: { derive: 'uuidv5', resumeArgs: ['--resume', '{session}'] },
    windowsShim: 'bypass',
    version: '2.1.278',
    source: 'claude --help（本机实测）',
    note: '提示词走 stdin。审查节点用 plan 档，实现节点用 acceptEdits 并放开 Write/Edit。',
    timeoutMs: 600_000,
  },  {
    id: 'dsh-acp',
    label: 'DeepSeek Harness（ACP）',
    vendor: 'DeepSeek',
    logo: '/logos/dsh.svg',
    launch: {
      bin: 'dsh',
      args: ['--profile', 'acp'],
      stdin: true,
      parser: 'dsh-json',
    },
    capabilities: {
      streaming: true,
      structured: true,
      resume: true,
      tools: true,
    },
    availability: 'ready',
    enabled: true,
    permissionArgs: {
      default: [],
      'accept-edits': [],
      auto: [],
      'bypass-permissions': [],
    },
    session: { derive: 'hooked', resumeArgs: [] },
    windowsShim: 'bypass',
    version: '0.2.0-rc.2',
    source: 'DeepSeek Harness ACP（dsh --profile acp）',
    note: '走 Agent Client Protocol。取消有协议级 session/cancel，会话续跑已实测通过。',
    timeoutMs: 600_000,
  },

  {
    id: 'codex',
    label: 'Codex CLI',
    vendor: 'OpenAI',
    logo: '/logos/codex.svg',
    launch: {
      bin: 'codex',
      args: ['exec', '--json', '--skip-git-repo-check', '{prompt}'],
      stdin: false,
      parser: 'codex-json',
      modelArgs: ['-m', '{model}'],
    },
    capabilities: {
      streaming: true,
      structured: false,
      resume: false,
      tools: true,
    },
    availability: 'installed',
    enabled: true,
    permissionArgs: {
      default: [],
      'accept-edits': ['--ask-for-approval', 'on-request'],
      auto: [
        '--ask-for-approval',
        'on-request',
        '-c',
        'approvals_reviewer="auto_review"',
      ],
      'bypass-permissions': ['--dangerously-bypass-approvals-and-sandbox'],
    },
    session: { derive: 'hooked', resumeArgs: ['resume', '{session}'] },
    windowsShim: 'bypass',
    source: 'codex exec --json（官方文档）',
    note: '默认沙箱只读，需要写盘时加到 bypass 档。工作区信任要显式写 -c projects={...trust_level="trusted"}。',
    timeoutMs: 300_000,
  },
  {
    id: 'opencode',
    cliModelCatalog: 'opencode',
    label: 'OpenCode',
    vendor: 'SST',
    logo: '/logos/opencode.svg',
    launch: {
      bin: 'opencode',
      args: ['run', '{prompt}', '--format', 'json'],
      stdin: false,
      parser: 'opencode-json',
      modelArgs: ['-m', '{model}'],
    },
    capabilities: {
      streaming: true,
      structured: false,
      resume: true,
      tools: true,
    },
    availability: 'installed',
    enabled: true,
    permissionArgs: {
      default: [],
      'accept-edits': [],
      auto: ['--auto'],
      'bypass-permissions': ['--auto'],
    },
    session: { derive: 'hooked', resumeArgs: ['--session', '{session}'] },
    windowsShim: 'bypass',
    source: 'opencode run --format json（NDJSON，官方文档）',
    note: '支持 Windows 桌面内置 CLI。模型用 provider/model ID，凭据由 OpenCode 管理。',
    timeoutMs: 300_000,
  },
  {
    id: 'qoder',
    label: 'Qoder CLI',
    vendor: 'Qoder',
    logo: '/logos/qoder.svg',
    launch: {
      bin: 'qoder',
      args: ['-p', '--output-format', 'stream-json'],
      stdin: true,
      parser: 'claude-stream-json',
      modelArgs: ['-m', '{model}'],
    },
    capabilities: {
      streaming: true,
      structured: true,
      resume: true,
      tools: true,
    },
    availability: 'missing',
    enabled: false,
    permissionArgs: {
      default: [],
      'accept-edits': ['--permission-mode', 'accept_edits'],
      auto: ['--permission-mode', 'accept_edits'],
      'bypass-permissions': ['--permission-mode', 'accept_edits'],
    },
    session: { derive: 'uuidv5', resumeArgs: ['--resume', '{session}'] },
    source: 'docs.qoder.com/cli/run-in-scripts',
    note: '接口刻意对齐 Claude Code，因此复用同一套解析器。无头模式需 accept_edits 才能改文件。',
    timeoutMs: 300_000,
  },
  {
    id: 'workbuddy',
    cliModelCatalog: 'codebuddy',
    label: 'CodeBuddy CLI',
    vendor: '腾讯',
    logo: '/logos/workbuddy.svg',
    launch: {
      bin: 'codebuddy',
      args: ['-p', '--output-format', 'stream-json', '--verbose'],
      stdin: true,
      parser: 'claude-stream-json',
      modelArgs: ['--model', '{model}'],
    },
    capabilities: {
      streaming: true,
      structured: true,
      resume: false,
      tools: true,
    },
    availability: 'missing',
    enabled: true,
    permissionArgs: {
      default: [],
      'accept-edits': ['--dangerously-skip-permissions'],
      auto: ['--dangerously-skip-permissions'],
      'bypass-permissions': ['--dangerously-skip-permissions'],
    },
    session: { derive: 'none', resumeArgs: [] },
    source: 'npm @tencent-ai/codebuddy-code',
    note: '使用 WorkBuddy Code 的 codebuddy 命令。安装后在终端用 /login 登录。',
    timeoutMs: 300_000,
  },
  {
    id: 'antigravity-acp', label: 'Antigravity CLI（ACP）', vendor: 'Google', logo: '/logos/antigravity-acp.svg',
    transport: 'acp', launch: { bin: 'agy', args: ['acp'], stdin: true, parser: 'dsh-json' },
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
    session: { derive: 'none', resumeArgs: [] },
    source: 'https://antigravity.google/docs/cli/acp/',
    note: '需 Antigravity CLI 1.5.0 或更高版本。在终端用 agy acp --help 核对支持，再用 agy 登录。工作台拒绝交互授权；本机自动模式及已有权限仍可能生效，启用前请核对。不自动迁移 Gemini CLI，不支持断点续跑。',
  },
  {
    id: 'junie-acp', label: 'Junie CLI（ACP）', vendor: 'JetBrains', logo: '/logos/junie-acp.svg',
    transport: 'acp', launch: { bin: 'junie', args: ['--acp', 'true'], stdin: true, parser: 'dsh-json' },
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
    session: { derive: 'none', resumeArgs: [] },
    source: 'https://junie.jetbrains.com/docs/junie-cli-acp.html',
    note: '请在终端先运行 junie 完成登录，并用 junie --help 确认支持 --acp。工作台不启用 Brave 模式，拒绝交互授权；本机已有允许列表仍可能生效，请先核对。不支持断点续跑。',
  },
  {
    id: 'gemini', label: 'Gemini CLI', vendor: 'Google', logo: '/logos/gemini.svg',
    transport: 'cli', launch: {bin: 'gemini', args: ["-p","Read the task from standard input.","--output-format","stream-json"], stdin: true, parser: 'claude-stream-json', modelArgs: ['--model','{model}']},
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: {'default': ['--approval-mode','default'], 'accept-edits': ['--approval-mode','default'], 'auto': ['--approval-mode','default'], 'bypass-permissions': ['--approval-mode','default']},
    session: {derive: 'none', resumeArgs: []}, source: 'https://geminicli.com/docs/cli/headless/',
    note: '旧版命令 gemini，与 agy 独立。Google 已停止通过个人免费、AI Pro 和 Ultra 渠道提供 Gemini CLI 服务；这些用户请改用 Antigravity CLI。已有配置保留，不会自动迁移或批准工具。',
  },
  {
    id: 'qwen', label: 'Qwen Code', vendor: 'Qwen', logo: '/logos/qwen.svg',
    transport: 'cli', launch: {bin: 'qwen', args: ["-p","Read the task from standard input.","--output-format","stream-json"], stdin: true, parser: 'claude-stream-json', modelArgs: ['--model','{model}']},
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: {'default': ['--approval-mode','default'], 'accept-edits': ['--approval-mode','default'], 'auto': ['--approval-mode','default'], 'bypass-permissions': ['--approval-mode','default']},
    session: {derive: 'none', resumeArgs: []}, source: 'https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/',
    note: '通过 stdin 提交任务，默认权限运行；不会自动批准工具，可能需要人工处理被拒的写入。请先安装并在终端登录；探测到可执行文件不代表登录或调用成功。',
  },
  {
    id: 'kimi-acp', label: 'Kimi Code（ACP）', vendor: 'Moonshot AI', logo: '/logos/kimi-acp.svg',
    transport: 'acp', launch: {bin: 'kimi', args: ["acp"], stdin: true, parser: 'dsh-json'},
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: {'default': [], 'accept-edits': [], 'auto': [], 'bypass-permissions': []},
    session: {derive: 'none', resumeArgs: []}, source: 'https://moonshotai.github.io/kimi-code/en/reference/kimi-acp',
    note: '使用本机 CLI 的 ACP 标准输入输出；交互授权请求默认拒绝。请先安装并在终端登录；探测到可执行文件不代表登录或调用成功。',
  },
  {
    id: 'copilot-acp', label: 'GitHub Copilot CLI（ACP）', vendor: 'GitHub', logo: '/logos/copilot-acp.svg',
    transport: 'acp', launch: {bin: 'copilot', args: ["--acp","--stdio"], stdin: true, parser: 'dsh-json'},
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: {'default': [], 'accept-edits': [], 'auto': [], 'bypass-permissions': []},
    session: {derive: 'none', resumeArgs: []}, source: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server',
    note: '使用本机 CLI 的 ACP 标准输入输出；交互授权请求默认拒绝。请先安装并在终端登录；探测到可执行文件不代表登录或调用成功。',
  },
  {
    id: 'kiro-acp', label: 'Kiro CLI（ACP）', vendor: 'AWS', logo: '/logos/kiro-acp.svg',
    transport: 'acp',
    launch: {
      bin: 'kiro-cli',
      args: ['acp', '--agent-engine', 'v3', '--workspace-trust=untrusted'],
      stdin: true, parser: 'dsh-json',
    },
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
    session: { derive: 'none', resumeArgs: [] },
    source: 'https://kiro.dev/docs/cli/reference/cli-commands/',
    note: '需要 Kiro CLI 3.9.0 或更高版本。请先在终端登录，再测试连接。使用 V3，不信任项目内配置，不代批工具请求。',
  },
  {
    id: 'vibe-acp', label: 'Mistral Vibe（ACP）', vendor: 'Mistral AI', logo: '/logos/vibe-acp.svg',
    transport: 'acp', launch: { bin: 'vibe-acp', args: [], stdin: true, parser: 'dsh-json' },
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
    session: { derive: 'none', resumeArgs: [] },
    source: 'https://github.com/mistralai/mistral-vibe/blob/main/docs/acp-setup.md',
    note: '请先在终端配置 Vibe，确认能运行 vibe-acp --version。工作台拒绝交互授权，不代为登录或信任项目。已有工具授权仍由 Vibe 管理，请先核对本机配置。不支持断点续跑。',
  },
  {
    id: 'zcode',
    label: 'Z Code',
    vendor: '智谱',
    logo: '/logos/zcode.svg',
    launch: {
      bin: 'zcode',
      args: ['--prompt', '{prompt}', '--mode', 'build', '--json'],
      stdin: false,
      parser: 'json-result',
    },
    capabilities: {
      streaming: false,
      structured: true,
      resume: false,
      tools: true,
    },
    availability: 'missing',
    enabled: false,
    // 权限与 --mode 共用同一个开关，改档时要同时替换 args 里的 build。
    permissionArgs: {
      default: [],
      'accept-edits': [],
      auto: [],
      'bypass-permissions': [],
    },
    session: { derive: 'none', resumeArgs: [] },
    source: 'zcode.z.ai / zai-org/ZCode',
    note: '权限模式 plan / build / edit / yolo 与 --mode 是同一个开关，编排器改档时需整条替换 args。',
    timeoutMs: 300_000,
  },
  {
    id: 'trae',
    label: 'Trae CLI',
    vendor: '字节跳动',
    logo: '/logos/trae.svg',
    launch: {
      bin: 'trae-cli',
      args: ['run', '{prompt}'],
      stdin: false,
      parser: 'plain',
      modelArgs: ['--model', '{model}'],
    },
    capabilities: {
      streaming: false,
      structured: false,
      resume: false,
      tools: true,
    },
    availability: 'missing',
    enabled: false,
    permissionArgs: {
      default: [],
      'accept-edits': [],
      auto: [],
      'bypass-permissions': [],
    },
    session: { derive: 'none', resumeArgs: [] },
    source: 'bytedance/trae-agent',
    note: '有两个同名 CLI：开源 trae-cli（本预设）与商业版 traecli。输出为纯文本，只能整体取回。',
    timeoutMs: 600_000,
  },
  {
    id: 'mcode', label: 'MiniMax Code（ACP）', vendor: 'MiniMax', logo: '/logos/mcode.svg',
    transport: 'acp', launch: { bin: 'mcode', args: ['acp'], stdin: true, parser: 'dsh-json' },
    capabilities: { streaming: true, structured: true, resume: true, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
    session: { derive: 'hooked', resumeArgs: [] },
    source: 'https://github.com/MiniMax-AI/minimax-code',
    note: '需安装 @minimax-ai/code 并在终端登录。模型由 ACP 精确协商；不会自动批准工具请求。续跑仅在原生会话和冻结模型档位都被客户端确认后启用。',
  },
  {
    id: 'pi', label: 'Pi Agent（RPC）', vendor: 'Pi', logo: '/logos/pi.svg',
    transport: 'pi-rpc', launch: { bin: 'pi', args: ['--mode', 'rpc', '--no-session', '--no-approve', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--tools', 'read,grep,find,ls'], stdin: true, parser: 'dsh-json' },
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'missing', enabled: false, timeoutMs: 300_000,
    permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
    session: { derive: 'none', resumeArgs: [] },
    source: 'https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md',
    note: '需安装 @earendil-works/pi-coding-agent 并配置提供商。仅按精确模型与支持的档位执行。只开放所需的文件工具，不运行 Shell、MCP 或扩展；不是操作系统沙箱。不接续外部会话。',
  },
];

export function findAgent(id: string | undefined): AgentProfile | undefined {
  if (!id) {
    return undefined;
  }
  return seedAgents.find((agent) => agent.id === id);
}

/**
 * 按平台名反查。节点历史数据只存了执行者名字，
 * 后端接管后应改为只认 agentId，这里只是过渡期的兜底。
 */
export function findAgentByLabel(label: string): AgentProfile | undefined {
  return seedAgents.find((agent) => agent.label === label);
}

/** 把 profile 拼成可复制的命令行（含权限档位的默认开关）。 */
export function formatCommand(
  profile: AgentProfile,
  policy: keyof AgentProfile['permissionArgs'] = 'default',
): string {
  const parts = [
    profile.launch.bin,
    ...profile.launch.args,
    ...profile.permissionArgs[policy],
  ];
  // ACP 标准输入传输 JSON-RPC，不能直接重定向纯文本提示词。
  if (profile.launch.stdin && profile.transport !== 'acp') {
    parts.push('< prompt.txt');
  }
  return parts.join(' ');
}
