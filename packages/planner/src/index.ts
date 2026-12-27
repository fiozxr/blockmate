import { randomUUID } from 'node:crypto';
import type {
  AgentGoal,
  AgentTask,
  SkillResult,
  TaskPriority,
  TaskStatus,
} from '@blockmate/shared-types';
import type { BlockmateDatabase } from '@blockmate/storage';
import type { SkillExecutionContext, SkillRegistry } from '@blockmate/skills';
import type { SubsystemLogger } from '@blockmate/logging';

export interface EnqueueTaskInput {
  title: string;
  description?: string;
  priority: TaskPriority;
  skillId: string;
  parameters?: Record<string, unknown>;
  parentGoalId?: string;
  maxAttempts?: number;
}

export interface TaskSchedulerEvents {
  onTaskUpdate?: (task: AgentTask) => void;
  onTaskComplete?: (task: AgentTask, result: SkillResult) => void;
  onQueueChange?: () => void;
}

/**
 * Priority-based deterministic task scheduler with SQLite checkpointing,
 * safe cancellation, interruption by higher-priority safety/user tasks,
 * and strict protection against conflicting simultaneous actions.
 */
export class TaskScheduler {
  private readonly queue: AgentTask[] = [];
  private activeTask: AgentTask | null = null;
  private activeAbort: AbortController | null = null;
  private activeGoal: AgentGoal | null = null;
  private processing = false;

  constructor(
    private readonly db: BlockmateDatabase,
    private readonly skills: SkillRegistry,
    private readonly getContext: () => Omit<SkillExecutionContext, 'signal' | 'onProgress'>,
    private readonly events: TaskSchedulerEvents = {},
    private readonly logger?: SubsystemLogger,
  ) {}

  getActiveTask(): AgentTask | null {
    return this.activeTask ? structuredClone(this.activeTask) : null;
  }

  getQueuedTasks(): AgentTask[] {
    return structuredClone(this.queue);
  }

  getActiveGoal(): AgentGoal | null {
    return this.activeGoal ? structuredClone(this.activeGoal) : null;
  }

  createGoal(userPrompt: string, title: string, tasks: EnqueueTaskInput[]): AgentGoal {
    const now = Date.now();
    const goal: AgentGoal = {
      id: randomUUID(),
      userPrompt,
      title,
      status: 'pending',
      tasks: [],
      createdAt: now,
      updatedAt: now,
    };

    this.db.db
      .prepare(
        `INSERT INTO goals (id, user_prompt, title, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(goal.id, goal.userPrompt, goal.title, goal.status, now, now);

    this.activeGoal = goal;
    for (const t of tasks) {
      const enqueued = this.enqueue({ ...t, parentGoalId: goal.id });
      goal.tasks.push(enqueued);
    }
    return structuredClone(goal);
  }

  enqueue(input: EnqueueTaskInput): AgentTask {
    const task: AgentTask = {
      id: randomUUID(),
      title: input.title,
      description: input.description ?? input.title,
      priority: input.priority,
      status: 'pending',
      skillId: input.skillId,
      parameters: input.parameters ?? {},
      parentGoalId: input.parentGoalId,
      progress: 0,
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 1,
      createdAt: Date.now(),
    };

    this.persistTask(task);
    this.queue.push(task);
    this.queue.sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);

    // Preempt lower-priority task immediately when a higher-priority task arrives
    if (this.activeTask && task.priority < this.activeTask.priority) {
      this.logger?.info('Preempting lower-priority task', {
        preempted: this.activeTask.title,
        preemptedBy: task.title,
      });
      this.activeAbort?.abort(new Error('Preempted by higher-priority task'));
    }

    this.events.onQueueChange?.();
    void this.pump();
    return structuredClone(task);
  }

  cancelAll(reason = 'Cancelled by user'): void {
    for (const t of this.queue) {
      t.status = 'cancelled';
      t.message = reason;
      t.finishedAt = Date.now();
      this.persistTask(t);
    }
    this.queue.length = 0;

    if (this.activeTask) {
      this.activeTask.status = 'cancelled';
      this.activeTask.message = reason;
      this.activeTask.finishedAt = Date.now();
      this.persistTask(this.activeTask);
      this.activeAbort?.abort(new Error(reason));
    }

    if (this.activeGoal) {
      this.activeGoal.status = 'cancelled';
      this.activeGoal.updatedAt = Date.now();
      this.updateGoalStatus(this.activeGoal.id, 'cancelled');
      this.activeGoal = null;
    }

    this.events.onQueueChange?.();
  }

  private async pump(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        if (task.status === 'cancelled') continue;

        this.activeTask = task;
        this.activeAbort = new AbortController();
        task.status = 'running';
        task.startedAt = Date.now();
        task.attempts++;
        this.persistTask(task);
        this.events.onTaskUpdate?.(structuredClone(task));
        this.events.onQueueChange?.();

        const baseCtx = this.getContext();
        const result = await this.skills.execute(task.skillId ?? '', task.parameters ?? {}, {
          ...baseCtx,
          signal: this.activeAbort.signal,
          onProgress: (progress, message) => {
            task.progress = progress;
            task.message = message;
            this.events.onTaskUpdate?.(structuredClone(task));
          },
        });

        const wasCancelled =
          this.activeAbort.signal.aborted ||
          (task.status as TaskStatus) === 'cancelled' ||
          result.error?.code === 'SKILL_CANCELLED';
        if (wasCancelled) {
          task.status = 'cancelled';
        } else if (result.success) {
          task.status = 'completed';
          task.progress = 1;
        } else if (task.attempts < task.maxAttempts && result.error?.recoverable) {
          task.status = 'pending';
          task.error = result.message;
          this.persistTask(task);
          this.queue.unshift(task);
          this.activeTask = null;
          this.activeAbort = null;
          continue;
        } else {
          task.status = 'failed';
          task.error = result.message;
        }

        task.message = result.message;
        task.finishedAt = Date.now();
        this.persistTask(task);
        this.syncGoal(task.parentGoalId);
        this.events.onTaskComplete?.(structuredClone(task), result);

        this.activeTask = null;
        this.activeAbort = null;
        this.events.onQueueChange?.();
      }
    } finally {
      this.processing = false;
      this.activeTask = null;
      this.activeAbort = null;
      this.events.onQueueChange?.();
    }
  }

  private syncGoal(goalId?: string): void {
    if (!goalId || !this.activeGoal || this.activeGoal.id !== goalId) return;
    const rows = this.db.db
      .prepare('SELECT status FROM tasks WHERE parent_goal_id = ?')
      .all(goalId) as Array<{ status: TaskStatus }>;
    if (rows.length === 0) return;

    let next: TaskStatus = 'running';
    if (rows.some((r) => r.status === 'failed')) next = 'failed';
    else if (rows.every((r) => r.status === 'completed')) next = 'completed';
    else if (rows.every((r) => r.status === 'cancelled')) next = 'cancelled';

    this.activeGoal.status = next;
    this.activeGoal.updatedAt = Date.now();
    this.updateGoalStatus(goalId, next);
  }

  private updateGoalStatus(id: string, status: TaskStatus): void {
    this.db.db
      .prepare('UPDATE goals SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, Date.now(), id);
  }

  private persistTask(task: AgentTask): void {
    this.db.db
      .prepare(
        `INSERT INTO tasks (
          id, title, description, priority, status, skill_id, parameters_json,
          parent_goal_id, progress, message, attempts, max_attempts,
          created_at, started_at, finished_at, error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          progress = excluded.progress,
          message = excluded.message,
          attempts = excluded.attempts,
          started_at = excluded.started_at,
          finished_at = excluded.finished_at,
          error = excluded.error`,
      )
      .run(
        task.id,
        task.title,
        task.description,
        task.priority,
        task.status,
        task.skillId ?? null,
        task.parameters ? JSON.stringify(task.parameters) : null,
        task.parentGoalId ?? null,
        task.progress,
        task.message ?? null,
        task.attempts,
        task.maxAttempts,
        task.createdAt,
        task.startedAt ?? null,
        task.finishedAt ?? null,
        task.error ?? null,
      );
  }
}
