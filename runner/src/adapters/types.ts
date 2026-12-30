import type { Reply, SessionSnapshot, PendingRequest } from '../session.ts';
import type { Observation } from '../telemetry.ts';

/**
 * Common adapter contract. An adapter runs one tool for one herd and
 * turns its signals into AgentEvents. Commands start, continue and stop work
 * in a session; events report what happens in it.
 */

export type AgentEvent =
  | { sessionId: string; kind: 'started' }
  | { sessionId: string; kind: 'busy' }
  /**
   * The agent, or something it waits for, does something. It changes
   * nothing but the time since its last sign; what counts depends on the tool.
   */
  | { sessionId: string; kind: 'alive' }
  | { sessionId: string; kind: 'waiting-for-human'; reason: 'permission' | 'question'; refusalReason?: string }
  | { sessionId: string; kind: 'waiting-for-quota' }
  | { sessionId: string; kind: 'waiting-for-retry' }
  | { sessionId: string; kind: 'succeeded' }
  | { sessionId: string; kind: 'failed'; error: string }
  | { sessionId: string; kind: 'interrupted' }
  /**
   * A finished step for telemetry: a model call, a tool, a wait or any
   * deterministic step. It never changes the state of the work. `origin` tells
   * apart work started by the session that may outlive it, e.g. a subagent.
   */
  | { sessionId: string; kind: 'observation'; origin: string; observation: Observation };

export interface AgentAdapter {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** The tool and its version, recorded with every run; optional. */
  describe?(): { tool: string; version?: string };
  /** A new session working in the given sandbox directory. */
  createSession(sandbox: string): Promise<string>;
  /** Sends work to a session; the execution runs asynchronously. */
  prompt(sessionId: string, sandbox: string, text: string, model?: string): Promise<void>;
  interrupt(sessionId: string, sandbox: string, signal?: AbortSignal): Promise<void>;
  events(): AsyncIterable<AgentEvent>;
  /**
   * Replaces the environment of the session's own shell commands only, never
   * the tool's whole server (per-session GitHub credentials); optional.
   */
  setEnvironment?(sessionId: string, sandbox: string, variables: Record<string, string>): Promise<void>;
  /** Reads a session's history and pending requests; optional. */
  history?(sessionId: string, sandbox: string): Promise<SessionSnapshot>;
  /** Only the requests waiting for an answer right now; optional. */
  pending?(sessionId: string, sandbox: string): Promise<PendingRequest[]>;
  /** One-off answers only: a permission is never saved as permanent; optional. */
  replyPermission?(
    sessionId: string,
    sandbox: string,
    requestId: string,
    decision: 'once' | 'reject',
    message?: string,
  ): Promise<void>;
  replyForm?(
    sessionId: string,
    sandbox: string,
    formId: string,
    answer: Extract<Reply, { kind: 'form' }>['answer'],
  ): Promise<void>;
}
