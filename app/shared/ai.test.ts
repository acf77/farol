import { describe, expect, it } from 'vitest'
import {
  AI_PROVIDERS,
  aiCommand,
  aiFixCommand,
  aiSelectionLabel,
  canAskApproval,
  CHAT_AGENT_PROVIDERS,
  cliFor,
  effortSupported,
  interactiveAiCommand,
  isAiProvider,
  managedAiCommand,
  managedGitRefusal,
  managedToolRefusal,
  modelsFor,
  needsFarolSandbox,
  normalizeAi,
  normalizeEffort,
  normalizeModel,
  normalizeOpenRouterAgent,
  pickerProviders,
  providerModels,
  subagentCommand,
  usesOpenRouterEnv,
  withModel
} from './ai'

/** The project `farol` server's tools that managed Claude must not call. */
const FAROL_TOOLS_OFF = [
  'mcp__farol__list_pipelines',
  'mcp__farol__run_pipeline',
  'mcp__farol__git_status',
  'mcp__farol__git_diff',
  'mcp__farol__git_log',
  'mcp__farol__git_show',
  'mcp__farol__git_commit',
  'mcp__farol__git_push',
  'mcp__farol__git_create_pr',
  'mcp__farol__git_pr_view',
  'mcp__farol__git_pr_comments',
  'mcp__farol__git_ci_log',
  'mcp__farol__git_edit_pr',
  'mcp__farol__git_comment_pr',
  // Without a permission prompt the CLI's own rules are the only barrier to these writes.
  ...['Edit', 'Write', 'NotebookEdit'].flatMap((tool) => ['.git', '.farol'].map((dir) => `${tool}(**/${dir}/**)`))
].join(',')

describe('normalizeAi', () => {
  it('keeps a known provider', () => {
    expect(normalizeAi('codex')).toBe('codex')
    expect(normalizeAi('cursor')).toBe('cursor')
    expect(normalizeAi('opencode')).toBe('opencode')
    expect(normalizeAi('openrouter')).toBe('openrouter')
    expect(normalizeAi('claude')).toBe('claude')
  })

  it('falls back to Claude for missing or unknown values', () => {
    expect(normalizeAi(undefined)).toBe('claude')
    expect(normalizeAi('gpt')).toBe('claude')
    expect(isAiProvider('agent')).toBe(false)
  })
})

describe('normalizeModel', () => {
  it('treats blank values as the CLI default', () => {
    expect(normalizeModel(undefined)).toBeUndefined()
    expect(normalizeModel('  ')).toBeUndefined()
    expect(normalizeModel('sonnet')).toBe('sonnet')
  })

  it('labels a stored id, including ones not in the catalog', () => {
    expect(aiSelectionLabel('claude', undefined)).toBe('Claude')
    expect(aiSelectionLabel('claude', 'sonnet')).toBe('Claude · Sonnet 5.5')
    expect(aiSelectionLabel('claude', 'custom-id')).toBe('Claude · custom-id')
    expect(aiSelectionLabel('cursor', undefined)).toBe('Cursor · Auto')
    expect(aiSelectionLabel('cursor', 'auto')).toBe('Cursor · Auto')
    expect(modelsFor('claude', 'custom-id').some((m) => m.id === 'custom-id')).toBe(true)
    expect(aiSelectionLabel('openrouter', undefined)).toBe('OpenRouter')
  })
})

describe('withModel', () => {
  it('inserts --model before the trailing prompt', () => {
    expect(withModel(['-p', 'review this'], 'sonnet')).toEqual(['-p', '--model', 'sonnet', 'review this'])
    expect(withModel(['-p', 'review this'], undefined)).toEqual(['-p', 'review this'])
  })
})

describe('aiCommand', () => {
  it('builds a non-interactive argv for each provider', () => {
    expect(aiCommand('claude', 'review this').args).toEqual(['-p', 'review this'])
    expect(aiCommand('codex', 'review this').args).toEqual([
      'exec',
      '-c',
      'approval_policy=never',
      '--sandbox',
      'read-only',
      'review this'
    ])
    expect(aiCommand('cursor', 'review this').args).toEqual([
      '-p',
      '--force',
      '--mode=ask',
      '--output-format',
      'text',
      'review this'
    ])
    // OpenCode's plan agent has no write tools; its shell is denied for the run.
    expect(aiCommand('opencode', 'review this').args).toEqual(['run', '--auto', '--agent', 'plan', 'review this'])
    expect(aiCommand('opencode', 'review this').opencodeConfig).toEqual({ agent: { plan: { permission: { bash: 'deny' } } } })
    expect(aiCommand('openrouter', 'review this').args).toEqual(['run', '--auto', '--agent', 'plan', 'review this'])
    // omp has no read-only sandbox flag, so the tool set enforces it.
    expect(aiCommand('omp', 'review this').args).toEqual([
      '-p',
      '--auto-approve',
      '--tools',
      'read,glob,grep,lsp',
      'review this'
    ])
  })

  it('passes --model through to each CLI', () => {
    expect(aiCommand('claude', 'review this', 'sonnet').args).toEqual([
      '-p',
      '--model',
      'sonnet',
      'review this'
    ])
    expect(aiCommand('codex', 'review this', 'gpt-5.6-terra').args).toContain('--model')
    expect(aiCommand('cursor', 'review this', 'composer-2.5').args).toEqual([
      '-p',
      '--force',
      '--mode=ask',
      '--output-format',
      'text',
      '--model',
      'composer-2.5',
      'review this'
    ])
    expect(aiCommand('cursor', 'review this', 'auto').args).toEqual([
      '-p',
      '--force',
      '--mode=ask',
      '--output-format',
      'text',
      '--model',
      'auto',
      'review this'
    ])
  })

  it('tries Cursor as agent, then cursor-agent', () => {
    expect(aiCommand('cursor', 'x').bins).toEqual(['agent', 'cursor-agent'])
  })
})

describe('managedAiCommand', () => {
  it('runs Codex as the chat agent in its own sandbox, resumed by thread, with Farol’s server', () => {
    const mcp = { command: '/app', args: ['mcp.js'], env: { FAROL_TASK: 't1' } }
    const build = managedAiCommand('codex', 'go', 'gpt-5.6', { mode: 'build', mcp, effort: 'high' })
    expect(build.stream).toBe('ndjson')
    expect(build.args.slice(0, 2)).toEqual(['exec', '--json'])
    expect(build.args.slice(-3)).toEqual(['--model', 'gpt-5.6', 'go'])
    const settings = build.args.filter((_, i) => build.args[i - 1] === '-c')
    expect(settings).toContain('approval_policy=never')
    expect(settings).toContain('default_permissions="farol-chat"')
    expect(settings).toContain('permissions.farol-chat.extends=":workspace"')
    expect(settings).toContain('permissions.farol-chat.filesystem={":workspace_roots"={"."="write",".farol"="read"},":tmpdir"="read",":slash_tmp"="read"}')
    expect(settings).toContain('permissions.farol-chat.network.enabled=true')
    expect(settings).toContain('mcp_servers.farol-chat.env={"FAROL_TASK"="t1"}')
    expect(settings).toContain('model_reasoning_effort="high"')
    // A profile is ignored when a sandbox mode is set, so Build sets none.
    expect(build.args).not.toContain('--sandbox')
    expect(settings.some((setting) => setting.startsWith('sandbox_mode'))).toBe(false)

    const plan = managedAiCommand('codex', 'look', undefined, { mode: 'plan' })
    expect(plan.args[plan.args.indexOf('--sandbox') + 1]).toBe('read-only')
    expect(plan.args).toContain('features.shell_tool=false')
    expect(plan.args.join(' ')).not.toContain('default_permissions')

    const resumed = managedAiCommand('codex', 'more', undefined, { mode: 'plan', resume: 'thread-1' })
    expect(resumed.args.slice(0, 3)).toEqual(['exec', 'resume', '--json'])
    expect(resumed.args.slice(-2)).toEqual(['thread-1', 'more'])
    expect(resumed.args).toContain('sandbox_mode="read-only"')
    expect(resumed.args).not.toContain('--sandbox')
  })

  it('refreshes the Claude system supplement without changing the positional prompt', () => {
    for (const resume of [undefined, 'chat-id']) {
      const args = managedAiCommand('claude', 'reply:ok', undefined, { resume, appendSystemPrompt: 'rules' }).args
      expect(args.at(-1)).toBe('reply:ok')
      expect(args.slice(args.indexOf('--system-prompt-snapshot'), args.indexOf('--append-system-prompt') + 2))
        .toEqual(['--system-prompt-snapshot', 'off', '--append-system-prompt', 'rules'])
    }
  })

  it('refuses providers without a native execution barrier in every launch mode', () => {
    for (const provider of AI_PROVIDERS.filter((provider) => !CHAT_AGENT_PROVIDERS.includes(provider))) {
      for (const mode of ['build', 'plan'] as const) {
        expect(() => managedAiCommand(provider, 'run git', undefined, {
          mode, resume: 'old-session', askApproval: true, tools: ['Bash']
        })).toThrow('has no chat-agent launch')
      }
    }
    for (const provider of CHAT_AGENT_PROVIDERS) expect(managedGitRefusal(provider)).toBeUndefined()
  })

  it('runs Antigravity as the chat agent over ACP: prompt, mode, resume, model and Farol’s server in the session', () => {
    const mcp = { command: '/app/Farol', args: ['/app/mcp.js'], env: { FAROL_TOOLS: 'delegate,delegate_many' } }
    const spec = managedAiCommand('antigravity', 'do it', 'gemini-3-pro', { mode: 'build', resume: ' s1 ', mcp, askApproval: true })
    expect(spec.bins).toEqual(['agy'])
    expect(spec.args).toEqual(['acp'])
    expect(spec.acp).toEqual({
      mode: 'build',
      asks: true,
      prompt: 'do it',
      resume: 's1',
      model: 'gemini-3-pro',
      mcpServers: [{ name: 'farol-chat', command: '/app/Farol', args: ['/app/mcp.js'], env: [{ name: 'FAROL_TOOLS', value: 'delegate,delegate_many' }] }]
    })
    // Plan never asks: Farol answers every permission request no.
    expect(managedAiCommand('antigravity', 'look', undefined, { mode: 'plan', askApproval: true }).acp).toMatchObject({ mode: 'plan', asks: false, mcpServers: [] })
  })

  it('keeps restricted mode, a sandboxed shell, and a closed MCP config on fresh and resumed runs', () => {
    for (const resume of [undefined, 'old-session']) {
      const args = managedAiCommand('claude', 'fix this', 'opus', { resume }).args
      expect(args).toContain('--restricted')
      expect(args).toContain('--strict-mcp-config')
      expect(args).toContain('--disable-slash-commands')
      expect(args).toContain('--no-chrome')
      expect(JSON.parse(args[args.indexOf('--settings') + 1])).toEqual({
        disableAllHooks: true,
        sandbox: {
          enabled: true,
          autoAllowBashIfSandboxed: true,
          allowUnsandboxedCommands: false,
          filesystem: { denyWrite: ['.git', '.farol'] }
        }
      })
      expect(JSON.parse(args[args.indexOf('--mcp-config') + 1])).toEqual({ mcpServers: {} })
      expect(args[args.indexOf('--disallowedTools') + 1]).toBe(FAROL_TOOLS_OFF)
      expect(args).not.toContain('bypassPermissions')
      const tools = args[args.indexOf('--tools') + 1].split(',')
      expect(tools).toContain('Read')
      expect(tools).toContain('Edit')
      expect(tools).toEqual([
        'Read', 'Glob', 'Grep', 'AskUserQuestion', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Bash'
      ])
      expect(tools).not.toContain('Agent')
      expect(args.slice(-3)).toEqual(['--model', 'opus', 'fix this'])
      expect(args.includes('--resume')).toBe(!!resume)
    }
  })

  it('ends the list-valued --tools flag before the prompt, so the prompt stays positional', () => {
    for (const model of [undefined, 'opus']) {
      const args = managedAiCommand('claude', 'fix this', model).args
      const next = args[args.indexOf('--tools') + 2]
      expect(next?.startsWith('--')).toBe(true)
      expect(args[args.length - 1]).toBe('fix this')
    }
  })

  it('intersects caller tools with the execution limit, including empty and Plan lists', () => {
    const forbidden = ['PowerShell', 'python', 'browser', 'Agent', 'Task', 'Skill', 'mcp__external__exec']
    for (const mode of ['build', 'plan'] as const) {
      const args = managedAiCommand('claude', 'x', undefined, {
        mode, tools: ['Read', 'Write', 'Bash', ...forbidden]
      }).args
      // Bash is in Build's ceiling only.
      expect(args[args.indexOf('--tools') + 1]).toBe(mode === 'plan' ? 'Read' : 'Read,Write,Bash')
    }
    const empty = managedAiCommand('claude', 'x', undefined, { tools: [] }).args
    expect(empty[empty.indexOf('--tools') + 1]).toBe('')
  })

  it('loads only the host managed server and keeps Ask first within the same limit', () => {
    const mcp = { command: '/app/Farol', args: ['/app/mcp.js'] }
    for (const askApproval of [true, false]) {
      const args = managedAiCommand('claude', 'x', undefined, { mcp, askApproval }).args
      expect(JSON.parse(args[args.indexOf('--mcp-config') + 1])).toEqual({ mcpServers: { 'farol-chat': mcp } })
      expect(args[args.indexOf('--permission-mode') + 1]).toBe(askApproval ? 'default' : 'dontAsk')
      expect(args).toContain('--restricted')
      expect(args.includes('--permission-prompt-tool')).toBe(askApproval)
      // A sandboxed command asks too when the developer is asked.
      expect(JSON.parse(args[args.indexOf('--settings') + 1]).sandbox.autoAllowBashIfSandboxed).toBe(!askApproval)
      expect(args.indexOf('--permission-mode')).toBeGreaterThan(args.indexOf('--allowedTools'))
      expect(args.at(-1)).toBe('x')
      // Handing work to subagents never asks, with either tool.
      const allowed = args[args.indexOf('--allowedTools') + 1].split(',')
      expect(allowed).toEqual(expect.arrayContaining(['mcp__farol-chat__delegate', 'mcp__farol-chat__delegate_many']))
    }
    const plan = managedAiCommand('claude', 'x', undefined, { mcp, askApproval: true, mode: 'plan' }).args
    expect(plan[plan.indexOf('--permission-mode') + 1]).toBe('plan')
    expect(plan[plan.indexOf('--tools') + 1]).not.toContain('Write')
    expect(plan).not.toContain('--permission-prompt-tool')
  })

  it("adds the developer's MCP servers to the Claude chat agent in Build only, by config path, and their tools always ask", () => {
    const mcp = { command: '/app/Farol', args: ['/app/mcp.js'] }
    const developerMcp = { config: '/home/dev/.claude.json', servers: ['paper', 'my.server'] }
    for (const askApproval of [false, true]) {
      const args = managedAiCommand('claude', 'x', undefined, { mcp, developerMcp, askApproval }).args
      expect(args).toContain('--strict-mcp-config')
      // The path follows Farol's own server: a server's entry (it may hold keys) never rides on the command line.
      expect(args.slice(args.indexOf('--mcp-config') + 1, args.indexOf('--disallowedTools'))).toEqual([
        JSON.stringify({ mcpServers: { 'farol-chat': mcp } }),
        developerMcp.config
      ])
      // Never allowed up front: each call goes to Farol's approval, with or without Ask first.
      expect(args[args.indexOf('--allowedTools') + 1]).not.toContain('mcp__paper')
      expect(args[args.indexOf('--permission-prompt-tool') + 1]).toBe('mcp__farol-chat__approve')
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('default')
      // Without Ask first the built-ins and the sandboxed shell still run without a prompt.
      expect(args[args.indexOf('--allowedTools') + 1].split(',').includes('Edit')).toBe(!askApproval)
      expect(JSON.parse(args[args.indexOf('--settings') + 1]).sandbox.autoAllowBashIfSandboxed).toBe(!askApproval)
    }
    for (const closed of [
      managedAiCommand('claude', 'x', undefined, { mcp, developerMcp, mode: 'plan' }),
      managedAiCommand('claude', 'x', undefined, { mcp, developerMcp: { ...developerMcp, servers: [] } }),
      // Nothing to ask through.
      managedAiCommand('claude', 'x', undefined, { developerMcp }),
      subagentCommand('claude', 'x', undefined, { mcp, developerMcp })
    ]) {
      expect(closed.args).not.toContain(developerMcp.config)
      expect(closed.args).not.toContain('--permission-prompt-tool')
    }
    // The approval path admits only those servers' tools, and only in Build.
    expect(managedToolRefusal('mcp__my_server__draw', {}, 'build', developerMcp.servers)).toBeUndefined()
    expect(managedToolRefusal('mcp__paper__draw', {}, 'plan', developerMcp.servers)).toBeDefined()
    expect(managedToolRefusal('mcp__external__exec', {}, 'build', developerMcp.servers)).toBeDefined()
  })

  it('admits the shell only in Build, and never an interpreter or custom tool', () => {
    for (const mode of ['build', 'plan', undefined] as const) {
      for (const name of ['shell', 'python', 'PowerShell', 'browser', 'Agent', 'Task', 'Skill', 'mcp__external__exec']) {
        expect(managedToolRefusal(name, { command: 'git status' }, mode)).toBe(
          'This tool is disabled. Use Farol actions for Git and pipelines for checks.'
        )
      }
    }
    expect(managedToolRefusal('Bash', { command: 'npm test' })).toBeUndefined()
    expect(managedToolRefusal('Bash', { command: 'npm test' }, 'build')).toBeUndefined()
    expect(managedToolRefusal('Bash', { command: 'npm test' }, 'plan')).toBeDefined()
    expect(managedToolRefusal('Write', { file_path: '.git/config' })).toBeDefined()
    // Farol runs what .farol holds, so a write there would run commands outside the barrier.
    expect(managedToolRefusal('Edit', { file_path: '/repo/.farol/pipelines.json' })).toBeDefined()
    expect(managedToolRefusal('Write', { file_path: 'docs/.farolish/x.md' }, 'build')).toBeUndefined()
    expect(managedToolRefusal('Write', { file_path: 'app.ts' }, 'plan')).toBeDefined()
    expect(managedToolRefusal('Write', { file_path: 'app.ts' }, 'build')).toBeUndefined()
    expect(managedToolRefusal('Read', {})).toBeUndefined()
  })

  it('offers approval only for the chat agents that can ask', () => {
    for (const provider of AI_PROVIDERS) expect(canAskApproval(provider)).toBe(provider === 'claude' || provider === 'antigravity')
  })

  it('keeps model, effort, resume, and stream output on supported launches', () => {
    const spec = managedAiCommand('claude', 'next', 'opus', { effort: 'high', resume: 's1' })
    expect(spec.args.slice(-5)).toEqual(['--resume', 's1', '--model', 'opus', 'next'])
    expect(spec.args[spec.args.indexOf('--effort') + 1]).toBe('high')
    expect(spec.stream).toBe('ndjson')
    expect(canAskApproval('claude')).toBe(true)
    expect(effortSupported('claude')).toBe(true)
    expect(normalizeEffort('ultra')).toBeUndefined()
  })

  it('runs OpenRouter through OpenCode with a prefixed --model', () => {
    expect(cliFor('openrouter')).toBe('opencode')
    expect(usesOpenRouterEnv('openrouter')).toBe(true)
    expect(usesOpenRouterEnv('opencode')).toBe(true)
    expect(usesOpenRouterEnv('claude')).toBe(false)
    expect(aiCommand('openrouter', 'review this', 'anthropic/claude-sonnet-4').args).toEqual([
      'run',
      '--auto',
      '--agent',
      'plan',
      '--model',
      'openrouter/anthropic/claude-sonnet-4',
      'review this'
    ])
    expect(interactiveAiCommand('openrouter')).toBe('opencode')
  })

  it('runs OpenRouter through upstream pi when chosen, with the same prefixed --model', () => {
    expect(normalizeOpenRouterAgent('pi')).toBe('pi')
    expect(normalizeOpenRouterAgent(undefined)).toBe('opencode')
    expect(normalizeOpenRouterAgent('omp')).toBe('opencode')
    expect(cliFor('openrouter', 'pi')).toBe('pi')
    expect(cliFor('claude', 'pi')).toBe('claude')
    const oneShot = aiCommand('openrouter', 'review this', 'anthropic/claude-sonnet-4', 'pi')
    expect(oneShot.bins).toEqual(['pi'])
    expect(oneShot.args).toEqual([
      '-p',
      '--tools',
      'read,grep,find,ls',
      '--model',
      'openrouter/anthropic/claude-sonnet-4',
      'review this'
    ])
    expect(interactiveAiCommand('openrouter', 'pi')).toBe('pi')
    expect(aiFixCommand('openrouter', undefined, 'pi')).toMatch(/^pi "/)
    // The choice only reroutes OpenRouter; plain OpenCode stays OpenCode.
    expect(cliFor('opencode', 'pi')).toBe('opencode')
  })

  it('shows OpenRouter after a key and catalog exist, listing only its pins', () => {
    expect(pickerProviders().includes('openrouter')).toBe(false)
    expect(pickerProviders({ hasKey: true, pinned: [] }).includes('openrouter')).toBe(false)
    expect(pickerProviders({ hasKey: true, pinned: ['openai/gpt-4o'] }).includes('openrouter')).toBe(
      true
    )
    expect(
      pickerProviders({ hasKey: true, pinned: [], catalog: [{ id: 'openai/gpt-4o', label: 'GPT-4o' }] })
    ).toContain('openrouter')
    const catalog = [
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4' },
      { id: 'openai/gpt-4o', label: 'GPT-4o' }
    ]
    expect(
      providerModels('openrouter', undefined, {
        openrouter: { pinned: ['openai/gpt-4o'], catalog }
      }).map((model) => model.id)
    ).toEqual(['openai/gpt-4o'])
    // Nothing pinned yet — the whole catalog, so the menu is never empty.
    expect(
      providerModels('openrouter', undefined, { openrouter: { pinned: [], catalog } }).map(
        (model) => model.id
      )
    ).toEqual(['anthropic/claude-sonnet-4', 'openai/gpt-4o'])
    // An unpinned id already in use stays selectable.
    expect(
      providerModels('openrouter', 'anthropic/claude-sonnet-4', {
        openrouter: { pinned: ['openai/gpt-4o'], catalog }
      }).map((model) => model.id)
    ).toEqual(['openai/gpt-4o', 'anthropic/claude-sonnet-4'])
  })

  it('prefers a discovered catalog over the built-in fallback list', () => {
    expect(
      providerModels('codex', undefined, {
        catalogs: { codex: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra' }] }
      }).map((m) => m.id)
    ).toEqual(['gpt-6-astra'])
    expect(
      providerModels('claude', undefined, {
        catalogs: { claude: [{ id: 'fable', label: 'Fable 5.1' }, { id: 'opus', label: 'Opus 5' }] }
      }).map((m) => m.id)
    ).toEqual(['fable', 'opus'])
  })

})

describe('subagentCommand', () => {
  const build = (provider: Parameters<typeof subagentCommand>[0], model?: string) => subagentCommand(provider, 'do it', model)
  const plan = (provider: Parameters<typeof subagentCommand>[0]) => subagentCommand(provider, 'do it', undefined, { mode: 'plan' })
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]

  it('builds a command for every provider, and keeps the chat’s own agent on CHAT_AGENT_PROVIDERS', () => {
    for (const provider of AI_PROVIDERS) {
      expect(subagentCommand(provider, 'x', undefined).bins.length).toBeGreaterThan(0)
      if (!CHAT_AGENT_PROVIDERS.includes(provider)) expect(() => managedAiCommand(provider, 'x')).toThrow('has no chat-agent launch')
    }
  })

  it('keeps Claude on managed Chat’s restricted launch', () => {
    const args = build('claude', 'opus').args
    expect(args).toContain('--restricted')
    expect(after(args, '--tools').split(',')).toContain('Bash')
    expect(after(plan('claude').args, '--tools').split(',')).not.toContain('Bash')
    expect(after(plan('claude').args, '--permission-mode')).toBe('plan')
  })

  it('confines Codex to its sandbox: a shell with network in Build, no shell in Plan, never without a sandbox', () => {
    const write = build('codex', 'gpt-5.6')
    expect(write.args).toEqual([
      'exec',
      '--json',
      '-c',
      'approval_policy=never',
      '-c',
      'web_search=live',
      '-c',
      'sandbox_workspace_write.exclude_slash_tmp=true',
      '-c',
      'sandbox_workspace_write.exclude_tmpdir_env_var=true',
      '-c',
      'sandbox_workspace_write.writable_roots=[]',
      '-c',
      'sandbox_workspace_write.network_access=true',
      '--sandbox',
      'workspace-write',
      '--model',
      'gpt-5.6',
      'do it'
    ])
    expect(write.stream).toBe('ndjson')
    // Plan has no shell: the read-only sandbox would still run commands.
    expect(plan('codex').args).toEqual([
      'exec',
      '--json',
      '-c',
      'approval_policy=never',
      '-c',
      'web_search=live',
      '-c',
      'features.shell_tool=false',
      '--sandbox',
      'read-only',
      'do it'
    ])
    for (const args of [write.args, plan('codex').args]) {
      expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
      expect(args).not.toContain('danger-full-access')
    }
  })

  it('runs Cursor under Farol with its own sandbox off, and its own plan mode for reading', () => {
    const write = build('cursor').args
    expect(write).toEqual(expect.arrayContaining(['-p', '--force', '--output-format', 'stream-json']))
    // One sandbox cannot start inside another, and Farol's is the one that is checked.
    expect(after(write, '--sandbox')).toBe('disabled')
    expect(write).not.toContain('--mode=plan')
    expect(plan('cursor').args).toContain('--mode=plan')
    expect(build('cursor').bins).toEqual(['agent', 'cursor-agent'])
  })

  it('runs Antigravity with the model before the prompt, and Plan read-only', () => {
    expect(build('antigravity', 'gemini-3-pro').args).toEqual([
      '--output-format',
      'stream-json',
      '--print-timeout',
      '30m',
      '--dangerously-skip-permissions',
      '--model',
      'gemini-3-pro',
      '-p',
      'do it'
    ])
    const read = plan('antigravity').args
    expect(read).toEqual(expect.arrayContaining(['--mode', 'plan']))
    expect(read).not.toContain('--dangerously-skip-permissions')
    expect(read.slice(-2)).toEqual(['-p', 'do it'])
  })

  it('gives OMP and Pi files, search and a shell in Build, OMP web search too, but no code or browser', () => {
    const omp = after(build('omp').args, '--tools').split(',')
    expect(omp).toEqual(['read', 'glob', 'grep', 'lsp', 'web_search', 'edit', 'write', 'notebook', 'bash'])
    const ompPlan = after(plan('omp').args, '--tools')
    expect(ompPlan).toBe('read,glob,grep,lsp,web_search')
    const pi = subagentCommand('openrouter', 'do it', 'anthropic/claude-sonnet-5', { via: 'pi' })
    expect(pi.bins).toEqual(['pi'])
    expect(after(pi.args, '--tools')).toBe('read,grep,find,ls,edit,write,bash')
    const piPlan = after(subagentCommand('openrouter', 'do it', undefined, { via: 'pi', mode: 'plan' }).args, '--tools')
    expect(piPlan).toBe('read,grep,find,ls')
    for (const tools of [omp, after(pi.args, '--tools').split(',')]) {
      for (const tool of ['python', 'eval', 'browser']) expect(tools).not.toContain(tool)
    }
    for (const tools of [ompPlan, piPlan]) expect(tools.split(',')).not.toContain('bash')
  })

  it('keeps OpenCode’s shell in Build, denies it in Plan, and sends OpenRouter through it by default', () => {
    const write = build('opencode')
    expect(write.args).toEqual(['run', '--format', 'json', '--auto', 'do it'])
    expect(write.opencodeConfig).toBeUndefined()
    const read = plan('opencode')
    expect(read.args).toEqual(expect.arrayContaining(['--agent', 'plan']))
    expect(read.opencodeConfig).toMatchObject({ agent: { plan: { permission: { bash: 'deny' } } }, permission: { bash: 'deny' } })
    expect(subagentCommand('openrouter', 'do it', undefined).bins).toEqual(['opencode'])
  })

  it('has Farol confine every writer that has neither a restricted mode nor a sandbox Farol can check', () => {
    const confined = AI_PROVIDERS.filter((provider) => needsFarolSandbox(provider))
    expect(confined).toEqual(['cursor', 'opencode', 'omp', 'antigravity', 'openrouter'])
    expect(needsFarolSandbox('openrouter', 'pi')).toBe(true)
    expect(needsFarolSandbox('claude')).toBe(false)
    expect(needsFarolSandbox('codex')).toBe(false)
    // Codex is the one writer left to its own sandbox, and it is never started without one.
    expect(after(build('codex').args, '--sandbox')).toBe('workspace-write')
  })

  it('never resumes a session, asks for approval or loads Farol’s tools on another provider', () => {
    const mcp = { command: '/app/Farol', args: ['/app/mcp.js'] }
    for (const provider of AI_PROVIDERS.filter((p) => p !== 'claude')) {
      const args = subagentCommand(provider, 'do it', undefined, { resume: 'old-session', mcp, askApproval: true }).args.join(' ')
      expect(args).not.toContain('old-session')
      expect(args).not.toContain('/app/mcp.js')
      expect(args).not.toContain('--permission-prompt-tool')
    }
  })
})

describe('omp', () => {
  it('is its own CLI, offered in the picker without any extra setup', () => {
    expect(cliFor('omp')).toBe('omp')
    expect(usesOpenRouterEnv('omp')).toBe(false)
    expect(pickerProviders()).toContain('omp')
    expect(AI_PROVIDERS).toContain('omp')
  })

  it('takes the prompt directly, interactively and headless', () => {
    expect(interactiveAiCommand('omp')).toBe('omp')
    expect(aiFixCommand('omp', 'REPORT.md')).toContain('omp "')
    expect(() => managedAiCommand('omp', 'fix this')).toThrow('has no chat-agent launch')
  })
})

describe('antigravity', () => {
  it('is its own CLI named agy, offered in the picker', () => {
    expect(cliFor('antigravity')).toBe('antigravity')
    expect(pickerProviders()).toContain('antigravity')
    expect(interactiveAiCommand('antigravity')).toBe('agy')
    expect(aiFixCommand('antigravity', 'REPORT.md')).toContain('agy "')
    expect(canAskApproval('antigravity')).toBe(true)
    expect(effortSupported('antigravity')).toBe(true)
  })

  it('runs a pipeline review in sandboxed plan mode that never waits on a permission prompt', () => {
    expect(aiCommand('antigravity', 'review').args).toEqual([
      '--mode',
      'plan',
      '--sandbox',
      '--dangerously-skip-permissions',
      '--output-format',
      'text',
      '--print-timeout',
      '30m',
      '-p',
      'review'
    ])
    expect(aiCommand('antigravity', 'review', 'gemini-3-pro').args.slice(-4)).toEqual([
      '--model',
      'gemini-3-pro',
      '-p',
      'review'
    ])
  })
})
