// Real-time event bus for agent manipulations and filesystem updates.
// Supports in-memory wakeups (<1ms) AND cross-process JSONL tailing (<5ms)
// so mcp/server.mjs and sidecars/panel/main.mjs share live agent feedback seamlessly.

import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import type { ActivityDomain, ActivityPhase, AgentActivityEvent, UiFocus } from '../shared/types';

export interface EmitActivityInput {
  phase: ActivityPhase;
  domain: ActivityDomain;
  tool: string;
  summary: string;
  workspaceRoot?: string;
  targetLabel?: string;
  focus?: UiFocus;
  error?: string;
}

export class ActivityBus {
  private readonly emitter = new EventEmitter();
  private readonly events: AgentActivityEvent[] = [];
  private seqCounter = 0;
  private changeEpoch = 0;
  private writerPath?: string;
  private writerByteOffset = 0;

  constructor(private readonly maxHistory = 60) {
    this.emitter.setMaxListeners(50);
  }

  public get latestSeq(): number {
    return this.seqCounter;
  }

  public get epoch(): number {
    return this.changeEpoch;
  }

  public attachWriter(jsonlPath: string, options?: { watchExternal?: boolean }): () => void {
    this.writerPath = jsonlPath;
    this.writerByteOffset = 0;
    try {
      fs.mkdirSync(path.dirname(jsonlPath), { recursive: true });
      if (fs.existsSync(jsonlPath)) {
        const stat = fs.statSync(jsonlPath);
        this.writerByteOffset = stat.size;
        const raw = fs.readFileSync(jsonlPath, 'utf8');
        const lines = raw.split(/\r?\n/).filter(Boolean).slice(-this.maxHistory);
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line) as AgentActivityEvent;
            if (typeof parsed.seq === 'number') {
              if (parsed.seq > this.seqCounter) {
                this.seqCounter = parsed.seq;
              }
              if (!this.events.some(e => e.seq === parsed.seq && e.timestamp === parsed.timestamp)) {
                this.events.push(parsed);
              }
            }
          } catch {
            // Skip malformed historical line
          }
        }
        if (this.events.length > this.maxHistory) {
          this.events.splice(0, this.events.length - this.maxHistory);
        }
      }
    } catch {
      // Ignore file init errors; in-memory bus continues working
    }

    if (!options?.watchExternal) {
      return () => {};
    }

    let partial = '';
    const drainExternal = (): void => {
      try {
        if (!fs.existsSync(jsonlPath)) {
          this.writerByteOffset = 0;
          partial = '';
          return;
        }
        const stat = fs.statSync(jsonlPath);
        if (stat.size < this.writerByteOffset) {
          this.writerByteOffset = 0;
          partial = '';
        }
        if (stat.size === this.writerByteOffset) {
          return;
        }
        const fd = fs.openSync(jsonlPath, 'r');
        try {
          const length = stat.size - this.writerByteOffset;
          const buf = Buffer.alloc(length);
          fs.readSync(fd, buf, 0, length, this.writerByteOffset);
          this.writerByteOffset = stat.size;
          const chunk = partial + buf.toString('utf8');
          const lines = chunk.split(/\r?\n/);
          partial = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) {
              continue;
            }
            try {
              const ev = JSON.parse(line) as AgentActivityEvent;
              this.ingestExternalEvent(ev);
            } catch {
              // Ignore malformed line
            }
          }
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // Ignore transient read race
      }
    };

    try {
      const targetName = path.basename(jsonlPath).toLowerCase();
      const watcher = fs.watch(path.dirname(jsonlPath), (_event, filename) => {
        if (!filename || filename.toLowerCase() === targetName) {
          drainExternal();
        }
      });
      return () => {
        try {
          watcher.close();
        } catch {
          // Ignore close errors
        }
      };
    } catch {
      return () => {};
    }
  }

  public attachWatcher(jsonlPath: string): () => void {
    let byteOffset = 0;
    let partial = '';

    const drainNewBytes = (): void => {
      try {
        if (!fs.existsSync(jsonlPath)) {
          byteOffset = 0;
          partial = '';
          return;
        }
        const stat = fs.statSync(jsonlPath);
        if (stat.size < byteOffset) {
          byteOffset = 0;
          partial = '';
        }
        if (stat.size === byteOffset) {
          return;
        }
        const fd = fs.openSync(jsonlPath, 'r');
        try {
          const length = stat.size - byteOffset;
          const buf = Buffer.alloc(length);
          fs.readSync(fd, buf, 0, length, byteOffset);
          byteOffset = stat.size;
          const chunk = partial + buf.toString('utf8');
          const lines = chunk.split(/\r?\n/);
          partial = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) {
              continue;
            }
            try {
              const ev = JSON.parse(line) as AgentActivityEvent;
              this.ingestExternalEvent(ev);
            } catch {
              // Ignore malformed line
            }
          }
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // Ignore transient read race
      }
    };

    try {
      fs.mkdirSync(path.dirname(jsonlPath), { recursive: true });
      drainNewBytes();
      const targetName = path.basename(jsonlPath).toLowerCase();
      const watcher = fs.watch(path.dirname(jsonlPath), (_event, filename) => {
        if (!filename || filename.toLowerCase() === targetName) {
          drainNewBytes();
        }
      });
      return () => {
        try {
          watcher.close();
        } catch {
          // Ignore
        }
      };
    } catch {
      return () => {};
    }
  }

  public ingestExternalEvent(ev: AgentActivityEvent): void {
    if (!ev || typeof ev.seq !== 'number') {
      return;
    }
    if (this.events.some(existing => existing.seq === ev.seq && existing.timestamp === ev.timestamp)) {
      return;
    }
    this.seqCounter = Math.max(this.seqCounter + 1, ev.seq);
    const normalized: AgentActivityEvent = { ...ev, seq: this.seqCounter };
    this.changeEpoch += 1;
    this.events.push(normalized);
    if (this.events.length > this.maxHistory) {
      this.events.shift();
    }
    this.emitter.emit('change', normalized);
  }

  public emitActivity(input: EmitActivityInput): AgentActivityEvent {
    this.seqCounter += 1;
    this.changeEpoch += 1;
    const event: AgentActivityEvent = {
      seq: this.seqCounter,
      timestamp: new Date().toISOString(),
      phase: input.phase,
      domain: input.domain,
      tool: input.tool,
      summary: input.summary,
      workspaceRoot: input.workspaceRoot,
      targetLabel: input.targetLabel,
      focus: input.focus,
      error: input.error,
    };
    this.events.push(event);
    if (this.events.length > this.maxHistory) {
      this.events.shift();
    }
    if (this.writerPath) {
      try {
        if (fs.existsSync(this.writerPath) && fs.statSync(this.writerPath).size > 65536) {
          const kept = this.events.map(e => JSON.stringify(e)).join('\n') + '\n';
          fs.writeFileSync(this.writerPath, kept, 'utf8');
        } else {
          fs.appendFileSync(this.writerPath, JSON.stringify(event) + '\n', 'utf8');
        }
        this.writerByteOffset = fs.statSync(this.writerPath).size;
      } catch {
        // Ignore disk write errors
      }
    }
    this.emitter.emit('change', event);
    return event;
  }

  public notifyExternalFileChange(workspaceRoot?: string): void {
    this.changeEpoch += 1;
    this.emitter.emit('change', { workspaceRoot });
  }

  public getEventsSince(sinceSeq: number): AgentActivityEvent[] {
    if (sinceSeq <= 0) {
      return this.events.slice(-20);
    }
    return this.events.filter(e => e.seq > sinceSeq);
  }

  public getRecentEvents(limit = 20): AgentActivityEvent[] {
    return this.events.slice(-limit);
  }

  public waitForChange(options: {
    sinceSeq: number;
    sinceEpoch?: number;
    timeoutMs?: number;
  }): Promise<{ timedOut: boolean; events: AgentActivityEvent[]; latestSeq: number; epoch: number }> {
    const timeoutMs = Math.max(50, Math.min(20000, options.timeoutMs ?? 8000));
    const hasNewEvents = this.seqCounter > options.sinceSeq;
    const hasNewEpoch = options.sinceEpoch !== undefined && this.changeEpoch > options.sinceEpoch;

    if (hasNewEvents || hasNewEpoch) {
      return Promise.resolve({
        timedOut: false,
        events: this.getEventsSince(options.sinceSeq),
        latestSeq: this.seqCounter,
        epoch: this.changeEpoch,
      });
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (timedOut: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.emitter.removeListener('change', onChange);
        resolve({
          timedOut,
          events: this.getEventsSince(options.sinceSeq),
          latestSeq: this.seqCounter,
          epoch: this.changeEpoch,
        });
      };

      const onChange = (): void => finish(false);
      const timer = setTimeout(() => finish(true), timeoutMs);
      this.emitter.on('change', onChange);
    });
  }
}
