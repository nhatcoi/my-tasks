import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { closeDb, getDb } from '../db.js';
import { createApp } from '../index.js';
import { parseCliStreamLine } from '../agent/jsonl-decoder.js';
import { getEnabledMcpServersForRuntime } from '../services/mcp-registry.js';
import { parseNotionIds } from '../services/notion-sync.js';
import { compileTaskAgentPrompt } from '../services/task-agents.js';

let tmpDir: string;
let app: ReturnType<typeof createApp>;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-tasks-test-'));
  process.env.DATA_DIR = tmpDir;
  closeDb();
  getDb();
  app = createApp(3456);
});

after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('My Tasks API & Core Workflow', () => {
  let captureId1 = 0;
  let captureId2 = 0;
  let taskId1 = 0;

  it('creates captures and deduplicates by externalId', async () => {
    const res1 = await app.request('/api/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'telegram',
        sender: 'Lead Minh (forward)',
        content: 'Chiều mai 17h chốt xong API thanh toán QR nhé em',
        externalId: 'telegram:100:1',
      }),
    });
    assert.equal(res1.status, 201);
    const data1 = (await res1.json()) as { capture: { id: number }; created: boolean };
    assert.equal(data1.created, true);
    captureId1 = data1.capture.id;

    // Same externalId returns existing without duplicating
    const resDup = await app.request('/api/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'telegram',
        content: 'duplicate',
        externalId: 'telegram:100:1',
      }),
    });
    assert.equal(resDup.status, 200);
    const dataDup = (await resDup.json()) as { capture: { id: number }; created: boolean };
    assert.equal(dataDup.created, false);
    assert.equal(dataDup.capture.id, captureId1);

    // Verbal capture
    const res2 = await app.request('/api/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'verbal',
        sender: 'Lead Minh',
        content: 'Nhớ thêm case webhook timeout vào API thanh toán QR luôn',
      }),
    });
    assert.equal(res2.status, 201);
    captureId2 = ((await res2.json()) as { capture: { id: number } }).capture.id;
  });

  it('creates proposal, approves into task, and merges a second proposal into that task', async () => {
    // 1. Create proposal for capture 1
    const propRes = await app.request('/api/proposals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create',
        title: 'Hoàn thiện API thanh toán QR',
        description: 'Chốt API thanh toán QR theo yêu cầu Lead Minh',
        priority: 'high',
        dueAt: '2026-12-01T17:00',
        tags: ['backend', 'payment'],
        subtasks: ['Viết endpoint tạo mã QR', 'Test sandbox'],
        reasoning: 'Lead nhắn trên Telegram cần xong chiều mai 17h',
        captureIds: [captureId1],
        createdBy: 'mcp',
      }),
    });
    assert.equal(propRes.status, 201);
    const prop = ((await propRes.json()) as { proposal: { id: number } }).proposal;

    // Approve proposal -> creates task
    const approveRes = await app.request(`/api/proposals/${prop.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(approveRes.status, 200);
    const approved = (await approveRes.json()) as {
      task: { id: number; title: string; subtasks: unknown[]; sourceLinks: unknown[] };
    };
    taskId1 = approved.task.id;
    assert.equal(approved.task.title, 'Hoàn thiện API thanh toán QR');
    assert.equal(approved.task.subtasks.length, 2);
    assert.equal(approved.task.sourceLinks.length, 1);

    // 2. Create MERGE proposal for verbal capture 2 into taskId1
    const mergePropRes = await app.request('/api/proposals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'merge',
        targetTaskId: taskId1,
        title: 'Hoàn thiện API thanh toán QR',
        description: 'Bổ sung xử lý webhook timeout (Lead nhắc miệng)',
        priority: 'urgent',
        tags: ['payment', 'webhook'],
        subtasks: ['Xử lý case webhook timeout'],
        captureIds: [captureId2],
        createdBy: 'mcp',
      }),
    });
    assert.equal(mergePropRes.status, 201);
    const mergeProp = ((await mergePropRes.json()) as { proposal: { id: number } }).proposal;

    const mergeApproveRes = await app.request(`/api/proposals/${mergeProp.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(mergeApproveRes.status, 200);
    const merged = (await mergeApproveRes.json()) as {
      task: {
        id: number;
        priority: string;
        tags: string[];
        subtasks: unknown[];
        linkedCaptures: unknown[];
      };
    };
    assert.equal(merged.task.id, taskId1);
    assert.equal(merged.task.priority, 'urgent');
    assert.equal(merged.task.subtasks.length, 3);
    assert.deepEqual(merged.task.tags, ['backend', 'payment', 'webhook']);
    assert.equal(merged.task.linkedCaptures.length, 2);
  });

  it('serves Streamable HTTP MCP tools/list and tools/call end-to-end', async () => {
    const listRes = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      result?: { tools?: Array<{ name: string }> };
    };
    const names = (listJson.result?.tools ?? []).map((t) => t.name);
    assert.ok(names.includes('daily_brief'));
    assert.ok(names.includes('list_inbox'));
    assert.ok(names.includes('create_proposal'));
    assert.ok(names.includes('add_capture'));

    // Call daily_brief via MCP
    const callRes = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'daily_brief',
          arguments: {},
        },
      }),
    });
    assert.equal(callRes.status, 200);
    const callJson = (await callRes.json()) as {
      result?: { content?: Array<{ text: string }> };
    };
    const brief = JSON.parse(callJson.result!.content![0].text) as {
      counts: { totalOpen: number };
    };
    assert.equal(brief.counts.totalOpen, 1);
  });

  it('extracts Notion database IDs from full URLs and raw UUIDs', () => {
    const parsed = parseNotionIds(
      'https://www.notion.so/myteam/a8aec43384f447edbb4390e8e45ac294?v=123\n11111111-2222-3333-4444-555555555555'
    );
    assert.deepEqual(parsed, [
      'a8aec43384f447edbb4390e8e45ac294',
      '11111111-2222-3333-4444-555555555555',
    ]);
  });

  it('discovers local Agent CLI providers & models, persists remembered model per provider, and normalizes streams', async () => {
    const provRes = await app.request('/api/agents/providers');
    assert.equal(provRes.status, 200);
    const provData = (await provRes.json()) as {
      providers: Array<{ id: string; installed: boolean; defaultModel: string | null; models: Array<{ id: string; label: string }> }>;
    };
    const ids = provData.providers.map((p) => p.id);
    assert.deepEqual(ids, ['claude', 'codex', 'agy', 'gemini', 'opencode']);
    for (const p of provData.providers) {
      assert.ok(Array.isArray(p.models) && p.models.length > 0, `Expected models for ${p.id}`);
    }

    // Persist AGY model + effort/mode preference, then switch to Claude and verify AGY prefs are still remembered
    const pref1 = await app.request('/api/agents/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'agy',
        model: 'gemini-4-neon-high',
        effort: 'high',
        accessMode: 'full_access',
        fastMode: true,
      }),
    });
    assert.equal(pref1.status, 200);

    const pref2 = await app.request('/api/agents/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'claude', model: 'opus', effort: 'medium', accessMode: 'plan' }),
    });
    assert.equal(pref2.status, 200);

    const prefGet = await app.request('/api/agents/preferences');
    assert.equal(prefGet.status, 200);
    const prefData = (await prefGet.json()) as {
      preferences: {
        provider: string;
        providerPreferences: Record<
          string,
          { model?: string; effort?: string; accessMode?: string; fastMode?: boolean }
        >;
      };
    };
    assert.equal(prefData.preferences.provider, 'claude');
    assert.equal(prefData.preferences.providerPreferences.claude?.model, 'opus');
    assert.equal(prefData.preferences.providerPreferences.claude?.accessMode, 'plan');
    assert.equal(prefData.preferences.providerPreferences.agy?.model, 'gemini-4-neon-high');
    assert.equal(prefData.preferences.providerPreferences.agy?.effort, 'high');
    assert.equal(prefData.preferences.providerPreferences.agy?.fastMode, true);

    // Create idle session with model & patch it via API
    const sessRes = await app.request('/api/agents/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'agy', model: 'gemini-4-neon-high', title: 'Test CLI Session' }),
    });
    assert.equal(sessRes.status, 201);
    const sessData = (await sessRes.json()) as {
      session: { id: string; status: string; provider: string; model: string | null };
    };
    assert.equal(sessData.session.status, 'idle');
    assert.equal(sessData.session.provider, 'agy');
    assert.equal(sessData.session.model, 'gemini-4-neon-high');

    const patchSess = await app.request(`/api/agents/sessions/${sessData.session.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'codex', model: 'gpt-5.4' }),
    });
    assert.equal(patchSess.status, 200);
    const patched = (await patchSess.json()) as {
      session: { provider: string; model: string | null };
    };
    assert.equal(patched.session.provider, 'codex');
    assert.equal(patched.session.model, 'gpt-5.4');

    // Verify Claude stream-json tool_use + text normalization
    const claudeEvents = parseCliStreamLine(
      'claude',
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'tu_1', name: 'mcp__my-tasks__daily_brief', input: {} },
            { type: 'text', text: 'Đã tổng hợp xong công việc hôm nay.' },
          ],
        },
      })
    );
    assert.equal(claudeEvents.length, 2);
    assert.equal(claudeEvents[0].type, 'tool_call');
    assert.equal(claudeEvents[0].toolName, 'mcp__my-tasks__daily_brief');
    assert.equal(claudeEvents[1].type, 'assistant_text');

    // Verify Codex exec --json normalization
    const codexEvents = parseCliStreamLine(
      'codex',
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'it_1', type: 'agent_message', text: 'Codex ready' },
      })
    );
    assert.equal(codexEvents.length, 1);
    assert.equal(codexEvents[0].text, 'Codex ready');

    // Verify AGY --output-format stream-json (event-based init, step_update tool/text_delta, result)
    const agyInit = parseCliStreamLine(
      'agy',
      JSON.stringify({ event: 'init', conversation_id: 'conv-agy-123', init: { model: 'gemini-4-neon-high' } })
    );
    assert.equal(agyInit[0]?.externalSessionId, 'conv-agy-123');

    const agyToolStart = parseCliStreamLine(
      'agy',
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-agy-123',
          step_index: 2,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'curl -s /api/health' } },
        },
      })
    );
    assert.equal(agyToolStart[0]?.type, 'tool_call');
    assert.equal(agyToolStart[0]?.toolCallId, 'agy_step_2');
    assert.equal(agyToolStart[0]?.toolName, 'run_command');

    const agyToolDone = parseCliStreamLine(
      'agy',
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-agy-123',
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', output: '{"ok":true}' },
        },
      })
    );
    assert.equal(agyToolDone[0]?.type, 'tool_result');
    assert.equal(agyToolDone[0]?.toolCallId, 'agy_step_2');
    assert.equal(agyToolDone[0]?.toolStatus, 'completed');
    assert.equal(agyToolDone[0]?.toolOutput, '{"ok":true}');

    const agyDelta = parseCliStreamLine(
      'agy',
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-agy-123',
          step_index: 3,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'Xin chào từ AGY!',
        },
      })
    );
    assert.equal(agyDelta[0]?.type, 'assistant_text');
    assert.equal(agyDelta[0]?.text, 'Xin chào từ AGY!');

    const agyResult = parseCliStreamLine(
      'agy',
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-agy-123',
          status: 'SUCCESS',
          response: 'Xin chào từ AGY!\n',
          duration_seconds: 2.5,
          usage: { input_tokens: 2279, cache_read_tokens: 23354, output_tokens: 136 },
        },
      })
    );
    assert.equal(agyResult[0]?.type, 'turn_complete');
    assert.equal(agyResult[0]?.durationMs, 2500);
    assert.equal(agyResult[0]?.text, 'Xin chào từ AGY!\n');
    assert.equal(agyResult[0]?.usage?.usedTokens, 25633);
    assert.equal(agyResult[0]?.usage?.outputTokens, 136);

    // Verify Claude result usage + contextWindow extraction
    const claudeResult = parseCliStreamLine(
      'claude',
      JSON.stringify({
        type: 'result',
        result: 'Xong.',
        total_cost_usd: 0.014,
        usage: { input_tokens: 1200, cache_read_input_tokens: 18000, cache_creation_input_tokens: 800, output_tokens: 250 },
        modelUsage: { 'claude-sonnet-4-6': { contextWindow: 200000 } },
      })
    );
    assert.equal(claudeResult[0]?.usage?.usedTokens, 20000);
    assert.equal(claudeResult[0]?.usage?.maxTokens, 200000);
    assert.equal(claudeResult[0]?.usage?.totalCostUsd, 0.014);
  });

  it('manages MCP registry JSON, blocks deploy on missing MCPs, asks follow-up questions, and deploys ready workers', async () => {
    // 1. Fresh MCP registry starts empty (TelegramMCP & NotionMCP are NOT enabled by default)
    const reg0 = await app.request('/api/mcp/registry');
    assert.equal(reg0.status, 200);
    const reg0Data = (await reg0.json()) as {
      registry: { servers: unknown[]; managed: { TelegramMCP: { connected: boolean }; NotionMCP: { connected: boolean } } };
    };
    assert.equal(reg0Data.registry.servers.length, 0);
    assert.equal(reg0Data.registry.managed.TelegramMCP.connected, false);
    assert.equal(reg0Data.registry.managed.NotionMCP.connected, false);

    // 2. Trying to deploy a Telegram worker before TelegramMCP is connected -> blocked (422)
    const blockedRes = await app.request('/api/task-agents/from-prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Watch Telegram messages from @tunguyen199003 and create tasks',
        runImmediately: false,
      }),
    });
    assert.equal(blockedRes.status, 422);
    const blockedData = (await blockedRes.json()) as {
      ok: boolean;
      preflight: { missingMcps: Array<{ id: string }>; questions: unknown[] };
    };
    assert.equal(blockedData.ok, false);
    assert.equal(blockedData.preflight.missingMcps[0]?.id, 'TelegramMCP');

    // 3. Analyze Notion prompt without URL/user -> reports NotionMCP missing AND follow-up questions
    const analyzeRes = await app.request('/api/task-agents/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Check Notion when tagged and create tasks',
      }),
    });
    assert.equal(analyzeRes.status, 200);
    const analyzed = (await analyzeRes.json()) as {
      preflight: { missingMcps: Array<{ id: string }>; questions: Array<{ field: string }> };
    };
    assert.equal(analyzed.preflight.missingMcps[0]?.id, 'NotionMCP');
    assert.ok(analyzed.preflight.questions.some((q) => q.field === 'notionPageUrls'));

    // 4. Save custom MCP via JSON editor -> appears in registry and allows deploying a custom worker
    const saveJsonRes = await app.request('/api/mcp/registry/json', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawJson: JSON.stringify({
          mcpServers: {
            LinearMCP: { enabled: true, command: 'npx', args: ['-y', '@linear/mcp'] },
          },
        }),
      }),
    });
    assert.equal(saveJsonRes.status, 200);
    const savedReg = (await saveJsonRes.json()) as {
      registry: { servers: Array<{ id: string; connected: boolean }> };
    };
    assert.equal(savedReg.registry.servers[0]?.id, 'LinearMCP');
    assert.equal(savedReg.registry.servers[0]?.connected, true);

    // 5. Deploy worker using LinearMCP with schedule -> succeeds (201)
    const okRes = await app.request('/api/task-agents/from-prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Every 30 minutes review LinearMCP assigned issues and sync to My Tasks',
        enabledMcpIds: ['LinearMCP'],
        runImmediately: false,
      }),
    });
    assert.equal(okRes.status, 201);
    const okData = (await okRes.json()) as {
      ok: boolean;
      agent: Parameters<typeof compileTaskAgentPrompt>[0];
    };
    assert.equal(okData.ok, true);
    assert.equal(okData.agent.triggerMode, 'schedule');
    assert.equal(okData.agent.scheduleIntervalMin, 30);
    assert.equal(okData.agent.mcpServers[0]?.id, 'LinearMCP');

    const compiled = compileTaskAgentPrompt(okData.agent, {
      triggerType: 'schedule',
    });
    assert.ok(compiled.includes('LinearMCP'));

    await app.request(`/api/task-agents/${okData.agent.id}`, { method: 'DELETE' });
  });

  it('supports NotionMCP OAuth HTTP headers, status detection, callback validation, and logout', async () => {
    // 1. Save an OAuth-style HTTP NotionMCP entry with Bearer header
    const putRes = await app.request('/api/mcp/registry/json', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawJson: JSON.stringify({
          mcpServers: {
            NotionMCP: {
              enabled: true,
              managed: 'notion',
              transport: 'http',
              url: 'https://mcp.notion.com/mcp',
              headers: {
                Authorization: 'Bearer test-oauth-token-123',
              },
            },
          },
        }),
      }),
    });
    assert.equal(putRes.status, 200);
    const putData = (await putRes.json()) as {
      registry: {
        managed: { NotionMCP: { connected: boolean; authMode?: string; installed: boolean } };
      };
    };
    assert.equal(putData.registry.managed.NotionMCP.installed, true);
    assert.equal(putData.registry.managed.NotionMCP.connected, true);
    assert.equal(putData.registry.managed.NotionMCP.authMode, 'oauth');

    // 2. Runtime MCP loader preserves HTTP headers
    const runtimeMcps = getEnabledMcpServersForRuntime(['NotionMCP']);
    assert.equal(runtimeMcps.length, 1);
    assert.equal(runtimeMcps[0]?.transport, 'http');
    assert.equal(runtimeMcps[0]?.url, 'https://mcp.notion.com/mcp');
    assert.equal(runtimeMcps[0]?.headers?.Authorization, 'Bearer test-oauth-token-123');

    // 3. Invalid OAuth callback returns 400 HTML with postMessage hook
    const cbRes = await app.request('/api/mcp/notion/oauth/callback?code=fake&state=invalid-state');
    assert.equal(cbRes.status, 400);
    const cbHtml = await cbRes.text();
    assert.ok(cbHtml.includes('my-tasks-notion-oauth'));

    // 4. Logout clears OAuth NotionMCP cleanly
    const logoutRes = await app.request('/api/mcp/notion/logout', { method: 'POST' });
    assert.equal(logoutRes.status, 200);
    const logoutData = (await logoutRes.json()) as {
      registry: { managed: { NotionMCP: { connected: boolean } }; servers: unknown[] };
    };
    assert.equal(logoutData.registry.managed.NotionMCP.connected, false);
    assert.equal(logoutData.registry.servers.length, 0);
  });

  it('manages built-in and custom RSS news sources and blocks SSRF on news image proxy', async () => {
    const listRes = await app.request('/api/news/sources');
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as {
      sources: Array<{ id: string; enabled: boolean; builtin?: boolean }>;
    };
    assert.ok(listData.sources.some((s) => s.id === 'vnexpress-sohoa' && s.enabled));
    assert.ok(listData.sources.some((s) => s.id === 'theverge' && s.enabled));

    // Toggle a built-in source
    const toggleRes = await app.request('/api/news/sources/techcrunch', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(toggleRes.status, 200);
    const toggled = (await toggleRes.json()) as {
      sources: Array<{ id: string; enabled: boolean }>;
    };
    assert.equal(toggled.sources.find((s) => s.id === 'techcrunch')?.enabled, true);

    // Add & delete a custom RSS source
    const addRes = await app.request('/api/news/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Custom Dev Feed',
        url: 'https://example.com/rss.xml',
        category: 'tech',
      }),
    });
    assert.equal(addRes.status, 201);
    const added = (await addRes.json()) as {
      sources: Array<{ id: string; name: string }>;
    };
    const custom = added.sources.find((s) => s.name === 'Custom Dev Feed');
    assert.ok(custom);

    const delRes = await app.request(`/api/news/sources/${custom.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    // News image proxy blocks localhost / private IPs (SSRF guard)
    const ssrfRes = await app.request('/api/news/image?url=http%3A%2F%2F127.0.0.1%3A3010%2Fapi%2Fhealth');
    assert.equal(ssrfRes.status, 404);
  });
});
