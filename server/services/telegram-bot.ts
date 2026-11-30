import fs from 'node:fs';
import path from 'node:path';
import { Bot } from 'grammy';
import { getUploadsDir } from '../db.js';
import { getDateStringInTz, getTimeHMInTz } from '../lib/dates.js';
import { runAiTriage, transcribeAudioFile } from './ai-triage.js';
import { createCapture, listCaptures } from './captures.js';
import { getInternalSettings, isAiConfigured } from './settings.js';
import { buildDailyBrief, updateTask } from './tasks.js';
import type { CaptureSource } from '../../shared/types.js';

interface BotRuntimeState {
  running: boolean;
  username: string | null;
  error: string | null;
}

let botInstance: Bot | null = null;
let runtimeState: BotRuntimeState = {
  running: false,
  username: null,
  error: null,
};
let dailyBriefTimer: NodeJS.Timeout | null = null;
let lastDailyBriefSentDate: string | null = null;

export function getTelegramBotState(): BotRuntimeState {
  return { ...runtimeState };
}

function getAllowedUserIdSet(): Set<string> {
  const raw = getInternalSettings().telegramAllowedUserIds;
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function isUserAllowed(userId?: number): { allowed: boolean; warning?: string } {
  if (!userId) return { allowed: false };
  const allowed = getAllowedUserIdSet();
  if (allowed.size === 0) {
    return {
      allowed: true,
      warning: `💡 Mẹo bảo mật: thêm ID \`${userId}\` vào ô "Allowed Telegram User IDs" trong Cài đặt Web để chỉ mình bạn dùng được bot.`,
    };
  }
  return { allowed: allowed.has(String(userId)) };
}

function extractForwardSender(msg: Record<string, unknown>): { sender: string; isForwarded: boolean } {
  const origin = msg.forward_origin as Record<string, unknown> | undefined;
  if (!origin) {
    const from = msg.from as { first_name?: string; last_name?: string; username?: string } | undefined;
    const name = [from?.first_name, from?.last_name].filter(Boolean).join(' ') || from?.username || 'Bạn';
    return { sender: name, isForwarded: false };
  }

  if (origin.type === 'user') {
    const u = origin.sender_user as { first_name?: string; last_name?: string; username?: string } | undefined;
    const name = [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || 'Telegram User';
    return { sender: `${name} (forward)`, isForwarded: true };
  }
  if (origin.type === 'hidden_user') {
    return { sender: `${String(origin.sender_user_name || 'Ẩn danh')} (forward)`, isForwarded: true };
  }
  if (origin.type === 'chat') {
    const c = origin.sender_chat as { title?: string } | undefined;
    return { sender: `${c?.title || 'Group Chat'} (forward)`, isForwarded: true };
  }
  if (origin.type === 'channel') {
    const c = origin.chat as { title?: string } | undefined;
    return { sender: `${c?.title || 'Channel'} (forward)`, isForwarded: true };
  }
  return { sender: 'Telegram (forward)', isForwarded: true };
}

async function downloadTelegramFile(token: string, filePath: string, prefix: string): Promise<string> {
  const url = `https://api.telegram.org/file/bot${token}/${filePath}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Không tải được file Telegram (${res.status})`);
  const arrBuf = await res.arrayBuffer();
  const ext = path.extname(filePath) || '.bin';
  const safeName = `${prefix}-${Date.now()}${ext}`;
  const dest = path.join(getUploadsDir(), safeName);
  fs.writeFileSync(dest, Buffer.from(arrBuf));
  return `/uploads/${safeName}`;
}

export function formatDailyBriefText(): string {
  const brief = buildDailyBrief();
  const lines: string[] = [`📋 BẢN TIN CÔNG VIỆC (${brief.todayDate})`];

  if (brief.overdue.length) {
    lines.push(`\n🔴 QUÁ HẠN (${brief.overdue.length}):`);
    for (const t of brief.overdue.slice(0, 8)) {
      lines.push(`• #${t.id} ${t.title}${t.dueAt ? ` (${t.dueAt})` : ''}`);
    }
  }

  if (brief.dueToday.length) {
    lines.push(`\n🟡 ĐẾN HẠN HÔM NAY (${brief.dueToday.length}):`);
    for (const t of brief.dueToday.slice(0, 8)) {
      lines.push(`• #${t.id} ${t.title}${t.dueAt ? ` (${t.dueAt.slice(11) || 'hôm nay'})` : ''}`);
    }
  }

  if (brief.inProgress.length) {
    lines.push(`\n🔵 ĐANG LÀM (${brief.inProgress.length}):`);
    for (const t of brief.inProgress.slice(0, 5)) {
      lines.push(`• #${t.id} ${t.title}`);
    }
  }

  if (!brief.overdue.length && !brief.dueToday.length && !brief.inProgress.length) {
    lines.push('\n✅ Hôm nay chưa có việc quá hạn hay đến hạn gấp!');
  }

  lines.push(
    `\n📥 Inbox chờ tổng hợp: ${brief.counts.pendingInbox} | Đề xuất chờ duyệt: ${brief.counts.pendingProposals}`
  );
  lines.push('Gõ /triage để AI tổng hợp Inbox, hoặc /done <id> để đánh dấu hoàn thành.');
  return lines.join('\n');
}

export async function startTelegramBot(): Promise<BotRuntimeState> {
  await stopTelegramBot();

  const settings = getInternalSettings();
  const token = settings.telegramBotToken.trim();
  if (!token) {
    runtimeState = { running: false, username: null, error: null };
    return getTelegramBotState();
  }

  try {
    const bot = new Bot(token);

    bot.command('whoami', async (ctx) => {
      const uid = ctx.from?.id;
      const cid = ctx.chat?.id;
      await ctx.reply(
        `👤 Telegram User ID: ${uid}\n💬 Chat ID: ${cid}\n\nDán User ID này vào Cài đặt My Tasks để khóa bot chỉ nhận tin từ bạn.`
      );
    });

    bot.command(['start', 'help'], async (ctx) => {
      const auth = isUserAllowed(ctx.from?.id);
      if (!auth.allowed) {
        await ctx.reply('⛔ Bạn chưa được cấp quyền dùng bot này. Gõ /whoami để xem User ID.');
        return;
      }
      await ctx.reply(
        [
          '👋 Chào bạn! Đây là trợ lý hứng việc cá nhân My Tasks.',
          '',
          'Cách dùng cực nhanh:',
          '• Forward tin nhắn giao việc từ Lead → tự lưu kèm tên người gửi',
          '• Nhắn text hoặc gửi Voice note việc giao bằng mồm → tự lưu (& gỡ băng bằng AI nếu có key)',
          '• Gửi ảnh chụp màn hình + caption → lưu vào Inbox',
          '',
          'Lệnh nhanh:',
          '/today — Xem việc quá hạn & hôm nay',
          '/inbox — Xem ghi chú đang chờ AI tổng hợp',
          '/triage — Chạy AI tổng hợp Inbox ngay',
          '/done <id> — Đánh dấu xong task #id',
          '/whoami — Lấy User ID của bạn',
          auth.warning ? `\n${auth.warning}` : '',
        ].join('\n')
      );
    });

    bot.command('today', async (ctx) => {
      if (!isUserAllowed(ctx.from?.id).allowed) return;
      await ctx.reply(formatDailyBriefText());
    });

    bot.command('inbox', async (ctx) => {
      if (!isUserAllowed(ctx.from?.id).allowed) return;
      const pending = listCaptures({ status: 'pending', limit: 15 });
      if (!pending.length) {
        await ctx.reply('📥 Inbox đang trống! Mọi ghi chú đã được xử lý.');
        return;
      }
      const lines = [`📥 Inbox hiện có ${pending.length} ghi chú chờ tổng hợp:`];
      for (const c of pending) {
        const preview = (c.transcript || c.content).replace(/\s+/g, ' ').slice(0, 90);
        lines.push(`• #${c.id} [${c.source}] ${preview}`);
      }
      lines.push('\nGõ /triage để AI tổng hợp, hoặc mở Web UI.');
      await ctx.reply(lines.join('\n'));
    });

    bot.command('triage', async (ctx) => {
      if (!isUserAllowed(ctx.from?.id).allowed) return;
      if (!isAiConfigured()) {
        await ctx.reply(
          '⚠️ Chưa cấu hình AI API key trong Web UI. Bạn có thể thêm Gemini/OpenAI/Anthropic key trong Cài đặt, hoặc nhờ AI Agent (Antigravity/Claude/Codex) tổng hợp qua MCP!'
        );
        return;
      }
      await ctx.reply('🤖 Đang tổng hợp Inbox bằng AI...');
      try {
        const res = await runAiTriage();
        if (!res.proposals.length) {
          await ctx.reply(`ℹ️ ${res.summary}`);
          return;
        }
        const lines = [`✨ ${res.summary}`];
        for (const p of res.proposals) {
          const actionIcon = p.action === 'merge' ? '🔗 Gộp' : '🆕 Mới';
          lines.push(
            `• ${actionIcon}: ${p.title}${p.dueAt ? ` — Hạn: ${p.dueAt}` : ''} [${p.priority}]`
          );
        }
        if (res.autoApprovedTasks.length) {
          lines.push(`\n✅ Đã tự động duyệt ${res.autoApprovedTasks.length} task vào danh sách chính.`);
        } else {
          lines.push('\n👉 Mở Web UI (tab Inbox & AI Triage) để duyệt 1 click!');
        }
        await ctx.reply(lines.join('\n'));
      } catch (err) {
        await ctx.reply(`❌ Lỗi AI Triage: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    bot.command('done', async (ctx) => {
      if (!isUserAllowed(ctx.from?.id).allowed) return;
      const arg = (ctx.match ?? '').trim().replace(/^#/, '');
      const taskId = Number(arg);
      if (!Number.isInteger(taskId) || taskId <= 0) {
        await ctx.reply('Cách dùng: /done <số ID task>, ví dụ: /done 3');
        return;
      }
      const updated = updateTask(taskId, { status: 'done' });
      if (!updated) {
        await ctx.reply(`Không tìm thấy task #${taskId}.`);
        return;
      }
      await ctx.reply(`✅ Đã hoàn thành task #${updated.id}: ${updated.title}`);
    });

    // Capture incoming text, forwarded messages, voice/audio, and photos
    bot.on('message', async (ctx) => {
      const auth = isUserAllowed(ctx.from?.id);
      if (!auth.allowed) {
        await ctx.reply('⛔ Bot này ở chế độ cá nhân. Gõ /whoami để xem User ID.');
        return;
      }

      const msg = ctx.message as unknown as Record<string, unknown>;
      const { sender, isForwarded } = extractForwardSender(msg);
      const externalId = `telegram:${ctx.chat.id}:${ctx.message.message_id}`;

      // 1. Voice or Audio
      const voice = ctx.message.voice || ctx.message.audio;
      if (voice) {
        try {
          const file = await ctx.api.getFile(voice.file_id);
          const mediaPath = file.file_path
            ? await downloadTelegramFile(token, file.file_path, 'tg-voice')
            : null;
          let transcript: string | null = null;
          if (mediaPath) {
            transcript = await transcribeAudioFile(
              mediaPath,
              ctx.message.voice ? 'audio/ogg' : voice.mime_type || 'audio/mpeg'
            );
          }

          const caption = ctx.message.caption?.trim() || '';
          const content =
            transcript || caption || `[Voice note ${voice.duration}s — mở Web UI để nghe lại]`;

          const { capture } = createCapture({
            source: isForwarded ? 'telegram' : 'verbal',
            externalId,
            sender,
            content: caption && transcript ? `${caption}\n${transcript}` : content,
            mediaPath,
            mediaType: 'voice',
            transcript,
            metadata: { chatId: ctx.chat.id, duration: voice.duration, isForwarded },
          });

          const replyLines = [
            `🎙️ Đã lưu ghi âm vào Inbox (#${capture.id})`,
            transcript ? `📝 Gỡ băng: "${transcript.slice(0, 240)}"` : '💡 Thêm Gemini/OpenAI key để tự gỡ băng giọng nói.',
            auth.warning ?? '',
          ].filter(Boolean);
          await ctx.reply(replyLines.join('\n'));
        } catch (err) {
          await ctx.reply(`❌ Lỗi lưu voice: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      // 2. Photo
      if (ctx.message.photo?.length) {
        try {
          const largest = ctx.message.photo[ctx.message.photo.length - 1];
          const file = await ctx.api.getFile(largest.file_id);
          const mediaPath = file.file_path
            ? await downloadTelegramFile(token, file.file_path, 'tg-photo')
            : null;
          const caption = ctx.message.caption?.trim() || '[Ảnh chụp màn hình từ Telegram]';

          const { capture } = createCapture({
            source: 'telegram',
            externalId,
            sender,
            content: caption,
            mediaPath,
            mediaType: 'image',
            metadata: { chatId: ctx.chat.id, isForwarded },
          });

          await ctx.reply(
            [`🖼️ Đã lưu ảnh + ghi chú vào Inbox (#${capture.id}).`, auth.warning ?? '']
              .filter(Boolean)
              .join('\n')
          );
        } catch (err) {
          await ctx.reply(`❌ Lỗi lưu ảnh: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      // 3. Plain text
      const text = ctx.message.text?.trim();
      if (!text || text.startsWith('/')) return;

      let source: CaptureSource = isForwarded ? 'telegram' : 'verbal';
      if (/^(tg|telegram):/i.test(text)) source = 'telegram';
      else if (/^(notion):/i.test(text)) source = 'notion';

      const { capture } = createCapture({
        source,
        externalId,
        sender,
        content: text,
        metadata: { chatId: ctx.chat.id, isForwarded },
      });

      const sourceTag = isForwarded ? `Telegram (${sender})` : 'Ghi chú nhanh';
      await ctx.reply(
        [
          `✅ Đã lưu vào Inbox (#${capture.id} • ${sourceTag})`,
          'Gõ /triage để AI tổng hợp thành task & deadline.',
          auth.warning ?? '',
        ]
          .filter(Boolean)
          .join('\n')
      );
    });

    bot.catch((err) => {
      runtimeState.error = err.message;
      console.error('[Telegram Bot error]', err.message);
    });

    const me = await bot.api.getMe();
    botInstance = bot;
    runtimeState = {
      running: true,
      username: me.username ?? null,
      error: null,
    };

    // Start long polling in background (do not await forever)
    bot
      .start({
        drop_pending_updates: false,
        onStart: () => {
          console.log(`[Telegram Bot] Running as @${me.username}`);
        },
      })
      .catch((err) => {
        runtimeState.running = false;
        runtimeState.error = err instanceof Error ? err.message : String(err);
        console.error('[Telegram Bot stopped with error]', runtimeState.error);
      });

    startDailyBriefScheduler();
    return getTelegramBotState();
  } catch (err) {
    runtimeState = {
      running: false,
      username: null,
      error: err instanceof Error ? err.message : String(err),
    };
    return getTelegramBotState();
  }
}

export async function stopTelegramBot(): Promise<BotRuntimeState> {
  if (dailyBriefTimer) {
    clearInterval(dailyBriefTimer);
    dailyBriefTimer = null;
  }
  if (botInstance) {
    try {
      await botInstance.stop();
    } catch {
      // ignore stop errors
    }
    botInstance = null;
  }
  runtimeState = { running: false, username: null, error: null };
  return getTelegramBotState();
}

export async function sendDailyBriefToTelegram(): Promise<{ sentCount: number; error?: string }> {
  if (!botInstance || !runtimeState.running) {
    return { sentCount: 0, error: 'Telegram Bot chưa chạy.' };
  }
  const userIds = Array.from(getAllowedUserIdSet());
  if (!userIds.length) {
    return { sentCount: 0, error: 'Chưa cấu hình Allowed Telegram User IDs.' };
  }
  const text = formatDailyBriefText();
  let sentCount = 0;
  for (const uid of userIds) {
    try {
      await botInstance.api.sendMessage(uid, text);
      sentCount++;
    } catch (err) {
      console.error(`[Telegram Daily Brief] failed for ${uid}:`, err);
    }
  }
  return { sentCount };
}

function startDailyBriefScheduler(): void {
  if (dailyBriefTimer) clearInterval(dailyBriefTimer);
  dailyBriefTimer = setInterval(async () => {
    const s = getInternalSettings();
    const targetTime = s.telegramDailyBriefTime.trim();
    if (!targetTime || !/^\d{2}:\d{2}$/.test(targetTime)) return;
    if (!runtimeState.running) return;

    const now = new Date();
    const today = getDateStringInTz(now, s.timezone);
    const hm = getTimeHMInTz(now, s.timezone);
    if (hm === targetTime && lastDailyBriefSentDate !== today) {
      lastDailyBriefSentDate = today;
      await sendDailyBriefToTelegram();
    }
  }, 30_000);
}
