// Which agent an MCP client is, from the name it gave when it connected, so
// HAM can show "Claude Code" with its logo rather than `claude-code`. The name
// is whatever the client says, so this is a friendlier label, not proof of
// who's asking.

/** The agents HAM has a logo for (renderer/src/assets/agents/<logo>.svg). */
export type AgentLogo =
  | 'claudecode'
  | 'claude'
  | 'codex'
  | 'openai'
  | 'cursor'
  | 'geminicli'
  | 'githubcopilot'
  | 'windsurf'
  | 'zed'
  | 'goose'
  | 'opencode'
  | 'cline'
  | 'roocode'
  | 'kiro'
  | 'amp'
  | 'junie'
  | 'trae'
  | 'qwen'
  | 'kimi'

export interface Agent {
  /** What to call it: the agent's own name when HAM knows it, else the client's name as given. */
  name: string
  logo: AgentLogo | null
}

/** Checked in order, against the name lowercased with punctuation turned to spaces, so the first match wins. */
const KNOWN: { match: RegExp; name: string; logo: AgentLogo }[] = [
  { match: /\bclaude ?code\b/, name: 'Claude Code', logo: 'claudecode' },
  { match: /\bclaude\b/, name: 'Claude', logo: 'claude' },
  { match: /\bcodex\b/, name: 'Codex', logo: 'codex' },
  { match: /\b(chatgpt|openai)\b/, name: 'ChatGPT', logo: 'openai' },
  { match: /\bcursor\b/, name: 'Cursor', logo: 'cursor' },
  { match: /\bgemini\b/, name: 'Gemini CLI', logo: 'geminicli' },
  { match: /\b(visual studio code|vs ?code)\b/, name: 'VS Code', logo: 'githubcopilot' },
  { match: /\bcopilot\b/, name: 'GitHub Copilot', logo: 'githubcopilot' },
  { match: /\bwindsurf\b/, name: 'Windsurf', logo: 'windsurf' },
  { match: /\bzed\b/, name: 'Zed', logo: 'zed' },
  { match: /\bgoose\b/, name: 'Goose', logo: 'goose' },
  { match: /\bopen ?code\b/, name: 'opencode', logo: 'opencode' },
  { match: /\broo ?(code|cline)?\b/, name: 'Roo Code', logo: 'roocode' },
  { match: /\bcline\b/, name: 'Cline', logo: 'cline' },
  { match: /\bkiro\b/, name: 'Kiro', logo: 'kiro' },
  { match: /\bamp\b/, name: 'Amp', logo: 'amp' },
  { match: /\bjunie\b/, name: 'Junie', logo: 'junie' },
  { match: /\btrae\b/, name: 'Trae', logo: 'trae' },
  { match: /\bqwen\b/, name: 'Qwen Code', logo: 'qwen' },
  { match: /\bkimi\b/, name: 'Kimi', logo: 'kimi' }
]

/** The agent behind an MCP client's name. */
export function agentFor(client: string): Agent {
  const words = client.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const known = KNOWN.find((k) => k.match.test(words))
  return known ? { name: known.name, logo: known.logo } : { name: client, logo: null }
}
