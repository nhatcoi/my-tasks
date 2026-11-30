import fs from 'node:fs';
import path from 'node:path';
import {
  addCalendarDays,
  getDateStringInTz,
  getVietnameseNowContext,
  normalizeDueAt,
} from '../lib/dates.js';
import { getUploadsDir } from '../db.js';
import {
  getCapturesByIds,
  listCaptures,
  setCapturesStatus,
  updateCapture,
} from './captures.js';
import { approveProposal, createProposal } from './proposals.js';
import {
  getActiveAiModel,
  getInternalSettings,
  isAiConfigured,
  type InternalSettings,
} from './settings.js';
import { listTasks } from './tasks.js';
import type { Capture, Proposal, Task, TaskPriority } from '../../shared/types.js';

interface LlmProposalRaw {
  action?: 'create' | 'merge';
  targetTaskId?: number | null;
  title?: string;
  description?: string;
  priority?: TaskPriority;
  dueAt?: string | null;
  tags?: string[];
  subtasks?: string[];
  reasoning?: string;
  captureIds?: number[];
  confidence?: number;
}

interface LlmTriageResponse {
  proposals?: LlmProposalRaw[];
  ignoredCaptureIds?: number[];
  summary?: string;
}

export interface TriageRunResult {
  proposals: Proposal[];
  autoApprovedTasks: Task[];
  ignoredCaptureIds: number[];
  summary: string;
  provider: string;
  model: string;
}

function buildCalendarReference(timeZone: string): string {
  const today = getDateStringInTz(new Date(), timeZone);
  const lines: string[] = [];
  for (let offset = 0; offset <= 14; offset++) {
    const d = addCalendarDays(today, offset);
    const [y, m, day] = d.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, day, 12, 0, 0));
    const wd = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(dt);
    const label = offset === 0 ? ' (Today)' : offset === 1 ? ' (Tomorrow)' : '';
    lines.push(`- ${d}: ${wd}${label}`);
  }
  return lines.join('\n');
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip markdown code fences if present
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim());
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Failed to parse JSON from AI response.');
  }
}

async function callGeminiJson(
  settings: InternalSettings,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    settings.geminiModel
  )}:generateContent?key=${encodeURIComponent(settings.geminiApiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text) throw new Error('Gemini returned empty response.');
  return text;
}

async function callOpenAiJson(
  settings: InternalSettings,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const url = `${settings.openaiBaseUrl.replace(/\/+$/, '')}/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.openaiApiKey}`,
    },
    body: JSON.stringify({
      model: settings.openaiModel,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content ?? '';
  if (!text) throw new Error('OpenAI returned empty response.');
  return text;
}

async function callAnthropicJson(
  settings: InternalSettings,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': settings.anthropicApiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: settings.anthropicModel,
      max_tokens: 4096,
      temperature: 0.2,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  const text = data.content?.find((c) => c.type === 'text')?.text ?? '';
  if (!text) throw new Error('Anthropic returned empty response.');
  return text;
}

async function callConfiguredLlmJson(
  settings: InternalSettings,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  if (settings.aiProvider === 'gemini') {
    return callGeminiJson(settings, systemPrompt, userPrompt);
  }
  if (settings.aiProvider === 'openai') {
    return callOpenAiJson(settings, systemPrompt, userPrompt);
  }
  return callAnthropicJson(settings, systemPrompt, userPrompt);
}

/**
 * Transcribes a local audio/voice file (e.g. Telegram .ogg voice note) into Vietnamese text
 * using Gemini multimodal audio or OpenAI Whisper when configured.
 */
export async function transcribeAudioFile(
  relativeMediaPath: string,
  mimeType = 'audio/ogg'
): Promise<string | null> {
  const settings = getInternalSettings();
  const filename = path.basename(relativeMediaPath);
  const fullPath = path.join(getUploadsDir(), filename);
  if (!fs.existsSync(fullPath)) return null;

  const buffer = fs.readFileSync(fullPath);

  if (settings.geminiApiKey.trim()) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      settings.geminiModel
    )}:generateContent?key=${encodeURIComponent(settings.geminiApiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: 'Hãy chép lại (transcribe) chính xác nội dung ghi âm công việc này bằng tiếng Việt (giữ nguyên thuật ngữ tiếng Anh nếu có). Chỉ trả về đoạn văn bản đã chép lại, không giải thích thêm.',
              },
              {
                inlineData: {
                  mimeType,
                  data: buffer.toString('base64'),
                },
              },
            ],
          },
        ],
      }),
    });

    if (res.ok) {
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const transcript = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
      if (transcript) return transcript;
    }
  }

  if (settings.openaiApiKey.trim()) {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mimeType }), filename);
    form.append('model', 'whisper-1');
    form.append('language', 'vi');

    const url = `${settings.openaiBaseUrl.replace(/\/+$/, '')}/audio/transcriptions`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.openaiApiKey}` },
      body: form,
    });

    if (res.ok) {
      const data = (await res.json()) as { text?: string };
      if (data.text?.trim()) return data.text.trim();
    }
  }

  return null;
}

export async function runAiTriage(options?: {
  captureIds?: number[];
  autoApprove?: boolean;
}): Promise<TriageRunResult> {
  const settings = getInternalSettings();
  if (!isAiConfigured(settings)) {
    throw new Error(
      'AI API key is not configured (Gemini/OpenAI/Anthropic). Add a key in Settings or use your local Agent CLI via MCP.'
    );
  }

  const captures: Capture[] = options?.captureIds?.length
    ? getCapturesByIds(options.captureIds)
    : listCaptures({ status: 'pending', limit: 50 });

  if (!captures.length) {
    return {
      proposals: [],
      autoApprovedTasks: [],
      ignoredCaptureIds: [],
      summary: 'No pending Inbox notes to triage.',
      provider: settings.aiProvider,
      model: getActiveAiModel(settings),
    };
  }

  // Transcribe any voice captures missing a transcript first
  for (const cap of captures) {
    if ((cap.mediaType === 'voice' || cap.mediaType === 'audio') && cap.mediaPath && !cap.transcript) {
      try {
        const text = await transcribeAudioFile(cap.mediaPath);
        if (text) {
          const updated = updateCapture(cap.id, {
            transcript: text,
            content: cap.content.startsWith('[Voice note') ? text : `${cap.content}\n[Transcript]: ${text}`,
          });
          if (updated) {
            cap.transcript = updated.transcript;
            cap.content = updated.content;
          }
        }
      } catch {
        // Non-fatal: continue triage with existing text
      }
    }
  }

  const openTasks = listTasks({ status: 'open' }).slice(0, 60);
  const nowContext = getVietnameseNowContext(settings.timezone);
  const calendarRef = buildCalendarReference(settings.timezone);

  const systemPrompt = `Bạn là trợ lý quản lý công việc cá nhân chuyên nghiệp cho kỹ sư/nhân sự Việt Nam.
Nhiệm vụ của bạn: đọc các ghi chú/tin nhắn thô (từ Telegram, Notion, hoặc ghi chú miệng từ sếp/lead), đối chiếu với danh sách task đang mở, rồi tổng hợp thành các đề xuất task rõ ràng, hành động được ngay.

QUY TẮC QUAN TRỌNG:
1. GỘP TRÙNG THÔNG MINH:
   - Nếu nhiều capture nói về CÙNG một đầu việc (ví dụ: lead nói miệng + nhắc trên Telegram + có card Notion), hãy gom chung vào 1 proposal duy nhất và liệt kê đủ tất cả captureIds liên quan.
   - Nếu capture bổ sung thông tin/deadline/yêu cầu cho 1 task ĐANG MỞ trong danh sách existingOpenTasks, hãy dùng action: "merge" và điền đúng targetTaskId.
   - Nếu là việc hoàn toàn mới, dùng action: "create", targetTaskId: null.
2. BÓC TÁCH DEADLINE CHÍNH XÁC:
   - Dựa đúng vào bảng lịch 14 ngày tới và thời gian hiện tại.
   - "hôm nay" / "EOD" -> ngày hôm nay lúc 18:00 (YYYY-MM-DDT18:00).
   - "sáng mai" -> ngày mai lúc 10:00; "cuối ngày mai" -> ngày mai lúc 18:00.
   - "thứ 6 tuần này", "trước họp sáng T2" -> tra đúng ngày trong bảng lịch.
   - Nếu hoàn toàn không nhắc đến thời hạn, đặt dueAt = null.
3. TIÊU ĐỀ & CHI TIẾT:
   - Tiêu đề ngắn gọn, bắt đầu bằng động từ hành động cụ thể bằng tiếng Việt.
   - description tổng hợp đầy đủ ngữ cảnh, yêu cầu, tên người giao (lead), link liên quan.
   - Nếu task phức tạp, chia thành 2-5 subtasks cụ thể.
   - priority: "urgent" (gấp/cháy/hôm nay/ASAP), "high" (quan trọng/lead giục/1-2 ngày tới), "medium" (bình thường), "low" (để sau/nice-to-have).
4. BỎ QUA NHIỄU:
   - Tin nhắn chỉ tán gẫu, cảm ơn, "ok em" không có hành động thì đưa ID vào ignoredCaptureIds.

CHỈ TRẢ VỀ JSON HỢP LỆ THEO SCHEMA:
{
  "summary": "Tóm tắt ngắn gọn 1-2 câu về đợt tổng hợp này",
  "proposals": [
    {
      "action": "create" | "merge",
      "targetTaskId": number | null,
      "title": "string",
      "description": "string",
      "priority": "urgent" | "high" | "medium" | "low",
      "dueAt": "YYYY-MM-DD" | "YYYY-MM-DDTHH:mm" | null,
      "tags": ["string"],
      "subtasks": ["string"],
      "reasoning": "Giải thích ngắn 1 câu lý do chọn deadline/ưu tiên hoặc gộp task",
      "captureIds": [number],
      "confidence": 0.0 - 1.0
    }
  ],
  "ignoredCaptureIds": [number]
}`;

  const userPrompt = `THỜI GIAN HIỆN TẠI: ${nowContext}

BẢNG LỊCH THAM CHIẾU:
${calendarRef}

DANH SÁCH TASK ĐANG MỞ (existingOpenTasks):
${JSON.stringify(
  openTasks.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    dueAt: t.dueAt,
    tags: t.tags,
    description: t.description.slice(0, 240),
  })),
  null,
  2
)}

CÁC GHI CHÚ / TIN NHẮN THÔ CẦN TỔNG HỢP (captures):
${JSON.stringify(
  captures.map((c) => ({
    id: c.id,
    source: c.source,
    sender: c.sender,
    createdAt: c.createdAt,
    sourceUrl: c.sourceUrl,
    content: c.content,
    transcript: c.transcript,
  })),
  null,
  2
)}`;

  const rawText = await callConfiguredLlmJson(settings, systemPrompt, userPrompt);
  const parsed = extractJsonObject(rawText) as LlmTriageResponse;

  const validCaptureIds = new Set(captures.map((c) => c.id));
  const validOpenTaskIds = new Set(openTasks.map((t) => t.id));

  const createdProposals: Proposal[] = [];
  const autoApprovedTasks: Task[] = [];
  const shouldAutoApprove = options?.autoApprove ?? settings.autoApproveProposals;

  for (const item of parsed.proposals ?? []) {
    const title = (item.title ?? '').trim();
    if (!title) continue;

    const cids = (item.captureIds ?? []).filter((id) => validCaptureIds.has(id));
    const priority: TaskPriority =
      item.priority && ['urgent', 'high', 'medium', 'low'].includes(item.priority)
        ? item.priority
        : 'medium';

    const action =
      item.action === 'merge' && item.targetTaskId && validOpenTaskIds.has(item.targetTaskId)
        ? 'merge'
        : 'create';

    const proposal = createProposal({
      action,
      targetTaskId: action === 'merge' ? item.targetTaskId ?? null : null,
      title,
      description: item.description ?? '',
      priority,
      dueAt: normalizeDueAt(item.dueAt),
      tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
      subtasks: Array.isArray(item.subtasks) ? item.subtasks.map(String) : [],
      reasoning: item.reasoning ?? '',
      captureIds: cids,
      confidence: typeof item.confidence === 'number' ? item.confidence : 0.85,
      createdBy: 'ai',
    });

    if (shouldAutoApprove) {
      const approved = approveProposal(proposal.id);
      if (approved) {
        createdProposals.push(approved.proposal);
        autoApprovedTasks.push(approved.task);
        continue;
      }
    }
    createdProposals.push(proposal);
  }

  const ignored = (parsed.ignoredCaptureIds ?? []).filter((id) => validCaptureIds.has(id));
  if (ignored.length) {
    setCapturesStatus(ignored, 'archived');
  }

  return {
    proposals: createdProposals,
    autoApprovedTasks,
    ignoredCaptureIds: ignored,
    summary:
      parsed.summary ||
      `Triaged ${captures.length} note(s) into ${createdProposals.length} proposal(s).`,
    provider: settings.aiProvider,
    model: getActiveAiModel(settings),
  };
}

export async function testAiConnection(): Promise<{ ok: boolean; provider: string; model: string; message: string }> {
  const settings = getInternalSettings();
  const model = getActiveAiModel(settings);
  if (!isAiConfigured(settings)) {
    return {
      ok: false,
      provider: settings.aiProvider,
      model,
      message: `API key missing for ${settings.aiProvider}.`,
    };
  }

  try {
    const raw = await callConfiguredLlmJson(
      settings,
      'Return valid JSON only: {"status":"ok","reply":"Connection successful"}',
      'Ping'
    );
    const parsed = extractJsonObject(raw) as { reply?: string };
    return {
      ok: true,
      provider: settings.aiProvider,
      model,
      message: parsed.reply || 'AI connection successful.',
    };
  } catch (err) {
    return {
      ok: false,
      provider: settings.aiProvider,
      model,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
