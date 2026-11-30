# My Tasks — Copilot Home, Paseo Agent CLI & Personal Task Hub

Ứng dụng web & **Chrome / Microsoft Edge New Tab Extension (Manifest V3)** giúp bạn:
- Mở tab mới là giao diện **Copilot Home** (hình nền núi hoàng hôn, thanh omnibar trung tâm, lối tắt nhanh, 3 thẻ kính mờ Today / Inbox / Agent CLI).
- Điều khiển trực tiếp **Agent CLI cục bộ** (`claude`, `codex`, `agy`, `gemini`, `opencode`) trong giao diện wrap phong cách **Paseo** (`surface0..4`, 5 dark tints, collapsible tool calls, streaming SSE).
- Hứng mọi đầu việc rải rác (Telegram, Notion, giao việc bằng mồm, chuột phải từ trang web) về một Inbox duy nhất → AI/Agent CLI tự tổng hợp, gộp trùng, bóc deadline → duyệt 1 click và hoàn thành.

---

## Cài Extension New Tab cho Chrome & Microsoft Edge

```bash
pnpm build   # Build Web UI, Server Daemon và Extension vào thư mục dist-extension/
```

1. Mở **`chrome://extensions`** (Google Chrome) hoặc **`edge://extensions`** (Microsoft Edge).
2. Bật **Developer mode** (Chế độ dành cho nhà phát triển).
3. Bấm **Load unpacked** → chọn thư mục **`dist-extension/`**.
4. Mở một **Tab mới** → giao diện Copilot Home + Paseo Agent CLI sẽ xuất hiện ngay!
5. Ngoài ra:
   - Bấm icon Extension trên thanh công cụ trình duyệt để mở **Side Panel** song song với Telegram Web / Notion.
   - Bôi đen đoạn giao việc trên bất kỳ trang web nào → **Chuột phải → Lưu vào My Tasks Inbox**.
   - Đảm bảo Local Daemon đang chạy tại `http://127.0.0.1:3010` (`PORT=3010 pnpm start`), hoặc đổi cổng trong **Cài đặt → Giao diện & Extension**.

---

## Tính năng chính

1. **Đầu vào đa nguồn (Capture Layer)**
   - **Telegram Bot (long-polling local)**: không cần VPS hay webhook. Forward tin nhắn từ lead (tự giữ tên người gửi/nhóm), nhắn nhanh text, gửi **Voice note** (tự lưu file nghe lại + tự gỡ băng tiếng Việt bằng Gemini/OpenAI), hoặc gửi ảnh chụp màn hình.
   - **Notion Sync**: kéo tự động các đầu việc mới cập nhật từ một hoặc nhiều Notion Database (hỗ trợ dán thẳng URL database, chống trùng tự động) — hoặc ghép **Notion MCP** với **My Tasks MCP**.
   - **Giao việc bằng mồm (Quick Capture)**: phím tắt `Ctrl+K` hoặc ô nhập nhanh ngay trên màn hình *Hôm nay*, hỗ trợ nhập giọng nói tiếng Việt (`vi-VN`) và ghi âm trực tiếp trên trình duyệt.
2. **AI Triage & Human-in-the-loop (Inbox → Proposals → Tasks)**
   - Hỗ trợ **2 chế độ AI**:
     - **Tích hợp sẵn API Key** (Gemini / OpenAI-compatible / Anthropic): bấm 1 nút **"AI Tổng hợp Inbox"** trên Web hoặc gõ `/triage` trên Telegram.
     - **Không cần API Key (qua MCP)**: dùng chính AI Agent bạn đang có (**Antigravity, Claude Code, Codex, Cursor**) kết nối tới **My Tasks MCP Server** để đọc Inbox, đối chiếu task đang mở và đẩy đề xuất vào hàng đợi duyệt trên Web UI!
   - Tự phát hiện việc trùng giữa nhiều nguồn (ví dụ note miệng + Telegram + Notion) và đề xuất **Gộp vào Task đang có (`merge`)** hoặc **Tạo Task mới (`create`)**.
3. **Giao diện thực thi tối giản**
   - **Hôm nay (Today)**: thống kê Quá hạn / Hôm nay / Đang làm / Đã xong, thanh tiến độ ngày, danh sách ưu tiên.
   - **Inbox & AI Triage**: màn hình 2 cột trực quan để chọn raw notes, xem/sửa nhanh đề xuất AI và duyệt 1 click.
   - **Sắp tới (Upcoming)**, **Bảng Kanban** (kéo-thả 4 cột), **Tất cả công việc** (tìm kiếm & lọc theo nguồn/ưu tiên/trạng thái).
   - **Truy vết ngữ cảnh gốc**: mọi task đều lưu link/trích dẫn tin nhắn Telegram, Notion và file ghi âm gốc.

---

## Cài đặt & Chạy nhanh

Yêu cầu: **Node.js 24+** (dùng sẵn SQLite native, không cần build C++ addon) và **pnpm**.

```bash
pnpm install

# Chạy chế độ phát triển (Web: http://localhost:5173 | API + MCP: http://127.0.0.1:3456)
pnpm dev

# Hoặc build bản gọn chạy 1 cổng duy nhất (http://127.0.0.1:3456)
pnpm build
pnpm start
```

Mọi dữ liệu được lưu cục bộ trong thư mục `data/` (`data/tasks.db` và `data/uploads/`).

---

## Kết nối Telegram Bot (2 phút)

1. Nhắn `@BotFather` trên Telegram → `/newbot` → lấy **Bot Token**.
2. Mở **Cài đặt & Kết nối → Telegram Bot** trên Web UI, dán token và bấm **Lưu & Chạy Bot**.
3. Nhắn `/whoami` cho bot của bạn để lấy **Telegram User ID**, dán vào ô **Allowed Telegram User IDs** để khóa bot chỉ nhận tin từ riêng bạn.
4. Từ giờ:
   - Forward tin nhắn từ lead cho bot → tự vào Inbox kèm tên người gửi.
   - Lead giao bằng mồm → nhắn vội hoặc bấm nút mic gửi voice note cho bot.
   - Các lệnh nhanh: `/today`, `/inbox`, `/triage`, `/done <id>`.

---

## Kết nối MCP Server (Antigravity / Claude Code / Codex / Cursor)

My Tasks cung cấp sẵn **cả 2 chuẩn transport MCP** cùng dùng chung database `data/tasks.db`:

### 1. Streamable HTTP (khi server đang chạy tại cổng `3456`)
- Endpoint: `http://127.0.0.1:3456/mcp`
- **Claude Code**:
  ```bash
  claude mcp add --transport http my-tasks http://127.0.0.1:3456/mcp
  ```
- **Codex CLI**:
  ```bash
  codex mcp add my-tasks --url http://127.0.0.1:3456/mcp
  ```

### 2. Stdio (chạy độc lập ngay cả khi tắt Web server — nhớ chạy `pnpm build` trước)
```json
{
  "mcpServers": {
    "my-tasks": {
      "command": "node",
      "args": [
        "--no-warnings",
        "/home/nhatcoi/Documents/personal/my-tasks/dist-server/server/mcp/stdio.js"
      ]
    }
  }
}
```

### Danh sách MCP Tools có sẵn
- `daily_brief` — Tổng hợp việc quá hạn, hôm nay, sắp tới và số lượng Inbox chờ xử lý
- `list_inbox` / `add_capture` — Đọc và nạp thêm raw notes (từ Telegram, Notion MCP, chat...)
- `list_tasks` / `get_task` / `create_task` / `update_task` / `complete_task` / `delete_task`
- `create_proposal` / `list_proposals` / `approve_proposal` / `dismiss_proposal`
- `sync_notion` — Kéo việc mới từ Notion databases
- Built-in Prompts: `triage_inbox` và `morning_briefing`

---

## Kiểm thử

```bash
pnpm typecheck
pnpm test
pnpm build
```
