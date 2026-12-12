// Which agent an MCP client is, from the name it gave.
import { describe, expect, it } from 'vitest'
import { agentFor } from '../src/shared/agents'

describe('agentFor', () => {
  it('names the agents HAM knows, however their clients spell it', () => {
    expect(agentFor('claude-code')).toEqual({ name: 'Claude Code', logo: 'claudecode' })
    expect(agentFor('Claude Code')).toEqual({ name: 'Claude Code', logo: 'claudecode' })
    expect(agentFor('claude-ai')).toEqual({ name: 'Claude', logo: 'claude' })
    expect(agentFor('codex-mcp-client')).toEqual({ name: 'Codex', logo: 'codex' })
    expect(agentFor('cursor-vscode')).toEqual({ name: 'Cursor', logo: 'cursor' })
    expect(agentFor('gemini-cli-mcp-client')).toEqual({ name: 'Gemini CLI', logo: 'geminicli' })
    expect(agentFor('Visual Studio Code')).toEqual({ name: 'VS Code', logo: 'githubcopilot' })
    expect(agentFor('Zed')).toEqual({ name: 'Zed', logo: 'zed' })
    expect(agentFor('opencode')).toEqual({ name: 'opencode', logo: 'opencode' })
  })

  it('keeps any other name as it was given, with no logo', () => {
    expect(agentFor('my-script')).toEqual({ name: 'my-script', logo: null })
    expect(agentFor('Unknown client')).toEqual({ name: 'Unknown client', logo: null })
    // Whole words only.
    expect(agentFor('example')).toEqual({ name: 'example', logo: null })
    expect(agentFor('lamp-server')).toEqual({ name: 'lamp-server', logo: null })
  })
})
