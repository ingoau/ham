import { Bot } from 'lucide-react'
import type { Agent, AgentLogo } from '@shared/agents'
import amp from '../assets/agents/amp.svg'
import claude from '../assets/agents/claude.svg'
import claudecode from '../assets/agents/claudecode.svg'
import cline from '../assets/agents/cline.svg'
import codex from '../assets/agents/codex.svg'
import cursor from '../assets/agents/cursor.svg'
import geminicli from '../assets/agents/geminicli.svg'
import githubcopilot from '../assets/agents/githubcopilot.svg'
import goose from '../assets/agents/goose.svg'
import junie from '../assets/agents/junie.svg'
import kimi from '../assets/agents/kimi.svg'
import kiro from '../assets/agents/kiro.svg'
import openai from '../assets/agents/openai.svg'
import opencode from '../assets/agents/opencode.svg'
import qwen from '../assets/agents/qwen.svg'
import roocode from '../assets/agents/roocode.svg'
import trae from '../assets/agents/trae.svg'
import windsurf from '../assets/agents/windsurf.svg'
import zed from '../assets/agents/zed.svg'

// From @lobehub/icons-static-svg 1.107.0 (MIT) and, for Zed, simple-icons 16.40.0 (CC0).
const LOGOS: Record<AgentLogo, string> = {
  amp,
  claude,
  claudecode,
  cline,
  codex,
  cursor,
  geminicli,
  githubcopilot,
  goose,
  junie,
  kimi,
  kiro,
  openai,
  opencode,
  qwen,
  roocode,
  trae,
  windsurf,
  zed
}

/** The agent's logo on a light tile (most are black marks, which a dark tile would hide), or a robot for one HAM doesn't know. */
export function AgentIcon({ agent, size }: { agent: Agent; size: number }) {
  return (
    <span className={agent.logo ? 'agent-icon' : 'agent-icon agent-icon-unknown'} style={{ width: size, height: size }} aria-hidden="true">
      {agent.logo ? (
        <img src={LOGOS[agent.logo]} alt="" draggable={false} style={{ width: Math.round(size * 0.6), height: Math.round(size * 0.6) }} />
      ) : (
        <Bot size={Math.round(size * 0.6)} strokeWidth={1.75} />
      )}
    </span>
  )
}
