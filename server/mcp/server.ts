import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getVietnameseNowContext } from '../lib/dates.js';
import { createCapture, listCaptures } from '../services/captures.js';
import { syncNotionDatabases } from '../services/notion-sync.js';
import {
  approveProposal,
  createProposal,
  dismissProposal,
  listProposals,
} from '../services/proposals.js';
import { getInternalSettings } from '../services/settings.js';
import {
  buildDailyBrief,
  createTask,
  deleteTask,
  getTaskById,
  listTasks,
  updateTask,
} from '../services/tasks.js';

function jsonResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

export function createMyTasksMcpServer(): McpServer {
  const server = new McpServer({
    name: 'my-tasks',
    version: '1.0.0',
  });

  // 1. Daily Brief
  server.tool(
    'daily_brief',
    'Get a full daily summary: overdue tasks, tasks due today, upcoming in 3 days, in-progress work, and pending inbox/proposal counts.',
    {},
    async () => jsonResult(buildDailyBrief())
  );

  // 2. List Inbox Captures
  server.tool(
    'list_inbox',
    'List raw unprocessed work captures (Telegram forwards, Notion items, verbal/voice notes) waiting for triage.',
    {
      status: z.enum(['pending', 'proposed', 'processed', 'archived', 'all']).default('pending'),
      source: z.enum(['telegram', 'notion', 'verbal', 'manual', 'mcp', 'all']).default('all'),
      limit: z.number().int().min(1).max(200).default(50),
    },
    async ({ status, source, limit }) => {
      const settings = getInternalSettings();
      const captures = listCaptures({ status, source, limit });
      return jsonResult({
        now: getVietnameseNowContext(settings.timezone),
        count: captures.length,
        captures,
      });
    }
  );

  // 3. Add Raw Capture
  server.tool(
    'add_capture',
    'Ingest a raw work message, Notion item, or verbal note into the Inbox for later triage (supports deduplication via externalId).',
    {
      source: z.enum(['telegram', 'notion', 'verbal', 'manual', 'mcp']).default('mcp'),
      content: z.string().min(1).describe('Raw note, message text, or Notion item details'),
      sender: z.string().optional().describe('Who assigned it (e.g. Lead Minh, Notion Sprint Board)'),
      sourceUrl: z.string().optional().describe('Original link to Notion page or chat'),
      externalId: z.string().optional().describe('Optional stable ID to prevent duplicate ingestion'),
    },
    async ({ source, content, sender, sourceUrl, externalId }) => {
      const res = createCapture({ source, content, sender, sourceUrl, externalId });
      return jsonResult(res);
    }
  );

  // 4. List Tasks
  server.tool(
    'list_tasks',
    'List canonical personal tasks filtered by view, status, priority, tag, source, or search text.',
    {
      view: z.enum(['today', 'overdue', 'upcoming', 'all']).optional(),
      status: z.enum(['open', 'todo', 'in_progress', 'waiting', 'done', 'all']).default('open'),
      priority: z.enum(['urgent', 'high', 'medium', 'low', 'all']).default('all'),
      tag: z.string().optional(),
      source: z.enum(['telegram', 'notion', 'verbal', 'manual', 'mcp', 'all']).optional(),
      search: z.string().optional(),
    },
    async (args) => {
      const tasks = listTasks(args);
      return jsonResult({ count: tasks.length, tasks });
    }
  );

  // 5. Get Task Details
  server.tool(
    'get_task',
    'Get full details of a single task including subtasks, personal notes, and all linked raw source captures.',
    {
      id: z.number().int().positive(),
    },
    async ({ id }) => {
      const task = getTaskById(id, true);
      if (!task) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Task #${id} not found.` }],
        };
      }
      return jsonResult(task);
    }
  );

  // 6. Create AI Proposal (for Web UI human-in-the-loop review)
  server.tool(
    'create_proposal',
    'Submit a synthesized task proposal (new task or merge into an existing task) into the Triage Queue for user review in the Web UI.',
    {
      action: z.enum(['create', 'merge']).default('create'),
      targetTaskId: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional()
        .describe('Required when action is "merge" to update an existing open task'),
      title: z.string().min(1).describe('Clear actionable task title'),
      description: z.string().optional().default(''),
      priority: z.enum(['urgent', 'high', 'medium', 'low']).default('medium'),
      dueAt: z
        .string()
        .nullable()
        .optional()
        .describe('Deadline in YYYY-MM-DD or YYYY-MM-DDTHH:mm (local timezone)'),
      tags: z.array(z.string()).optional().default([]),
      subtasks: z.array(z.string()).optional().default([]),
      reasoning: z.string().optional().default('').describe('Brief explanation of deadline/priority/merge'),
      captureIds: z.array(z.number().int().positive()).optional().default([]),
      confidence: z.number().min(0).max(1).optional().default(0.9),
    },
    async (args) => {
      const proposal = createProposal({
        ...args,
        createdBy: 'mcp',
      });
      return jsonResult(proposal);
    }
  );

  // 7. List Proposals
  server.tool(
    'list_proposals',
    'List AI/MCP task proposals currently in the Triage Queue.',
    {
      status: z.enum(['pending', 'approved', 'dismissed', 'all']).default('pending'),
    },
    async ({ status }) => {
      const proposals = listProposals(status);
      return jsonResult({ count: proposals.length, proposals });
    }
  );

  // 8. Approve Proposal
  server.tool(
    'approve_proposal',
    'Approve a pending proposal, creating or updating the canonical task and marking its linked captures processed.',
    {
      id: z.number().int().positive(),
    },
    async ({ id }) => {
      const res = approveProposal(id);
      if (!res) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Pending proposal #${id} not found.` }],
        };
      }
      return jsonResult(res);
    }
  );

  // 9. Dismiss Proposal
  server.tool(
    'dismiss_proposal',
    'Dismiss a pending proposal and either return its captures to Inbox or archive them.',
    {
      id: z.number().int().positive(),
      archiveCaptures: z.boolean().default(false),
    },
    async ({ id, archiveCaptures }) => {
      const res = dismissProposal(id, archiveCaptures);
      if (!res) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Proposal #${id} not found.` }],
        };
      }
      return jsonResult(res);
    }
  );

  // 10. Create Task Directly
  server.tool(
    'create_task',
    'Create a canonical task directly in My Tasks.',
    {
      title: z.string().min(1),
      description: z.string().optional().default(''),
      status: z.enum(['todo', 'in_progress', 'waiting', 'done']).default('todo'),
      priority: z.enum(['urgent', 'high', 'medium', 'low']).default('medium'),
      dueAt: z.string().nullable().optional().describe('YYYY-MM-DD or YYYY-MM-DDTHH:mm'),
      tags: z.array(z.string()).optional().default([]),
      subtasks: z.array(z.string()).optional().default([]),
      sourceSummary: z.string().optional(),
      notes: z.string().optional().default(''),
      captureIds: z.array(z.number().int().positive()).optional(),
    },
    async (args) => jsonResult(createTask(args))
  );

  // 11. Update Task
  server.tool(
    'update_task',
    'Update fields of an existing task (title, description, status, priority, dueAt, tags, subtasks, notes).',
    {
      id: z.number().int().positive(),
      title: z.string().min(1).optional(),
      description: z.string().optional(),
      status: z.enum(['todo', 'in_progress', 'waiting', 'done']).optional(),
      priority: z.enum(['urgent', 'high', 'medium', 'low']).optional(),
      dueAt: z.string().nullable().optional(),
      tags: z.array(z.string()).optional(),
      subtasks: z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            done: z.boolean(),
          })
        )
        .optional(),
      notes: z.string().optional(),
    },
    async ({ id, ...patch }) => {
      const task = updateTask(id, patch);
      if (!task) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Task #${id} not found.` }],
        };
      }
      return jsonResult(task);
    }
  );

  // 12. Complete Task
  server.tool(
    'complete_task',
    'Mark a task as done.',
    {
      id: z.number().int().positive(),
    },
    async ({ id }) => {
      const task = updateTask(id, { status: 'done' });
      if (!task) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Task #${id} not found.` }],
        };
      }
      return jsonResult(task);
    }
  );

  // 13. Delete Task
  server.tool(
    'delete_task',
    'Delete a task permanently by ID.',
    {
      id: z.number().int().positive(),
    },
    async ({ id }) => {
      const ok = deleteTask(id);
      return jsonResult({ deleted: ok, id });
    }
  );

  // 14. Sync Notion
  server.tool(
    'sync_notion',
    'Pull latest updated items from configured Notion databases into the Inbox.',
    {},
    async () => {
      try {
        const res = await syncNotionDatabases();
        return jsonResult(res);
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: err instanceof Error ? err.message : String(err),
            },
          ],
        };
      }
    }
  );

  // Resources
  server.registerResource(
    'today-brief',
    'mytasks://brief/today',
    {
      title: 'Today Daily Brief',
      description: 'Live JSON summary of overdue, today, in-progress tasks and inbox counters.',
      mimeType: 'application/json',
    },
    async () => ({
      contents: [
        {
          uri: 'mytasks://brief/today',
          mimeType: 'application/json',
          text: JSON.stringify(buildDailyBrief(), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'pending-inbox',
    'mytasks://inbox/pending',
    {
      title: 'Pending Inbox Captures',
      description: 'Raw unprocessed notes/messages from Telegram, Notion, and verbal captures.',
      mimeType: 'application/json',
    },
    async () => ({
      contents: [
        {
          uri: 'mytasks://inbox/pending',
          mimeType: 'application/json',
          text: JSON.stringify(listCaptures({ status: 'pending', limit: 100 }), null, 2),
        },
      ],
    })
  );

  // Reusable Prompts
  server.registerPrompt(
    'triage_inbox',
    {
      title: 'Triage Inbox into Tasks & Deadlines',
      description:
        'Read pending Inbox notes (Telegram, Notion, verbal), compare with open tasks, deduplicate, and create proposals in the Triage Queue.',
    },
    async () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              'Triage my pending Inbox notes in My Tasks:',
              '1. Call `list_inbox(status="pending")` to read all unprocessed notes.',
              '2. Call `list_tasks(status="open")` to avoid duplicate tasks.',
              '3. Merge related notes into a single proposal with all `captureIds`. Use `action="merge"` + `targetTaskId` when updating an existing open task.',
              '4. Extract clear titles, context descriptions, accurate deadlines (YYYY-MM-DD or YYYY-MM-DDTHH:mm), priority, tags, and subtasks.',
              '5. Call `create_proposal` for each item so I can approve in one click, then summarize briefly.',
            ].join('\n'),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'morning_briefing',
    {
      title: 'Daily Work Briefing',
      description: 'Review overdue, due-today, and upcoming tasks, and suggest a priority order.',
    },
    async () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Call `daily_brief` and `list_inbox(status="pending")`, then give a concise prioritized plan for today: what to tackle first, what is overdue or at risk, and any urgent Inbox notes.',
          },
        },
      ],
    })
  );

  return server;
}
