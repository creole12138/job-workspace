# 求职工作台

投递追踪、面试复盘、Offer 对比，一页搞定。

- **投递追踪**：卡片 / 看板两种视图，拖动卡片推进阶段；超过 7 天没进展自动提醒
- **圆环漏斗**：投递 → Offer 五个阶段的人数、流失和转化率，点击任意阶段跳到对应投递
- **面试轮次**：自定义类型、状态和先后顺序，支持同名轮次。各轮淘汰率仅统计已有通过或未通过结果的面试。
- **日历**：笔试、面试标在日期上，时间冲突标红
- **面试复盘**：按轮次记录问题、回答要点、没答好的地方，按公司和题型筛选
- **Offer 对比**：自动算年包和公积金 / CPF，按成长空间、工作强度、匹配度打分

在线体验：<https://creole12138.github.io/job-workspace/>，在登录页点「查看示例」即可用虚构数据体验，无需账号，改动不保存。

## 部署你自己的版本

本仓库的 `index.html` 连接的是作者自己的 Supabase 项目。页面里的 publishable key 本来就可以公开，数据靠数据库的行级权限保护，别人拿到也读不到作者的数据。但如果你 fork 后直接使用，就会连到作者的数据库，而且无法登录（作者已关闭注册）。请按下面步骤换成你自己的 Supabase 项目，全部用免费额度即可。

### 1. Fork 并开启 GitHub Pages

Fork 本仓库，然后进入你的仓库 **Settings → Pages**，Source 选 **Deploy from a branch**，Branch 选 `main`、`/(root)`，保存。几分钟后页面会发布在 `https://<你的用户名>.github.io/job-workspace/`。

### 2. 新建 Supabase 项目并建表

1. 在 <https://supabase.com> 注册并新建项目，区域选离你近的。
2. 打开左侧 **SQL Editor → New query**，粘贴 [`supabase/setup.sql`](supabase/setup.sql) 的全部内容，点 **Run**。看到 `Success. No rows returned` 即成功。

### 3. 换成你的项目地址和密钥

在 Supabase 的 **Project Settings → API Keys** 找到 **Publishable key**（以 `sb_publishable_` 开头），在 **Data API** 找到 **Project URL**（形如 `https://xxxx.supabase.co`）。

然后修改两个文件：

- `index.html`：搜索 `SB_URL` 和 `SB_KEY`，替换成你的 Project URL 和 Publishable key。
- `.github/workflows/keepalive.yml`：把里面的地址和 `apikey` 也换成你的。

> 只用 **Publishable key**。**Secret key 不要放进代码**，它可以绕过所有权限。

### 4. 设置登录

1. **Authentication → URL Configuration**：Site URL 和 Redirect URLs 都填你的 GitHub Pages 地址。
2. **Authentication → Users → Add user → Create new user**：填你的邮箱，勾选 **Auto Confirm User**。
3. **Authentication → Sign In / Providers**：关掉 **Allow new users to sign up**，这样只有你自己能登录。

之后打开页面，输入邮箱、点「发送登录链接」，在邮件里点链接即可登录。

> Supabase 自带的邮件服务每小时只能发很少几封，连续点发送可能被限流，等几分钟再试即可。

### 5. 开启保活任务

Supabase 免费项目连续 7 天无访问会自动暂停。`.github/workflows/keepalive.yml` 每 3 天访问一次数据库来保持活跃。Fork 来的仓库默认不运行定时任务，需要到仓库的 **Actions** 页面点一下启用。

## 文件说明

| 文件 | 作用 |
|---|---|
| `index.html` | 整个网页，单文件，无需构建 |
| `supabase/setup.sql` | 建表，并开启「每个账号只能读写自己的数据」的权限规则 |
| `.github/workflows/keepalive.yml` | 每 3 天访问一次数据库，防止免费项目被暂停 |

## Google 主日历同步（可选）

日历卡片下方的「Google 日历」可连接个人主日历。按首次授权时的设备时区解释工作台时间，初次连接、登录加载、投递保存和删除后同步未结束的笔试与面试安排。单独的下一步待办、投递备注和简历不会同步。解除绑定会移除访问凭据，保留 Google 上已有的安排。关闭网页期间不会定时同步，下一次加载会重试。

1. 在 Supabase SQL Editor 执行 [calendar.sql](supabase/calendar.sql)。连接表仅供服务端使用。
2. 在 Google Cloud 启用 Calendar API，配置 OAuth 同意屏幕和 Web 应用客户端。申请 `https://www.googleapis.com/auth/calendar.events.owned`，回调地址为 `https://creole12138.github.io/job-workspace/calendar-callback.html`。自部署时换成自己的地址。测试模式要添加测试账号，刷新令牌通常 7 天到期。
3. 在 Supabase Edge Functions Secrets 配置 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`CALENDAR_TOKEN_KEY`（用 `openssl rand -base64 32` 独立生成并保密）和 `CALENDAR_HOME`（线上工作台的 HTTPS 地址，以 / 结尾）。更换加密密钥前先解除绑定。
4. 部署 [calendar](supabase/functions/calendar) 目录的两个源文件，命令为 `supabase functions deploy calendar --no-verify-jwt`。函数内部会通过 Supabase Auth 校验登录凭据。发布 index.html 和 calendar-callback.html 后，从线上工作台连接 Google 账号。

用 `node --test tests/calendar.test.mjs` 离线检查同步逻辑。Google 授权允许管理账号拥有的日历中的日程。函数只向 primary 写入私人日程，按账号和应用标记查询，仅修改匹配的事件。已添加参与者或重复规则的事件需要先人工处理。

## AI 功能（可选）

每条投递卡片上的「准备」按钮可以：

- **我的资料**：上传简历 PDF、粘贴链接或粘贴文字，AI 整理成结构化简历，可预览、可编辑后保存
- **一键生成准备材料**：结合投递信息、公司公开资料和「我的资料」里的简历，生成这场面试的准备材料
- **导入面试纪要**：粘贴或上传飞书妙记、豆包、腾讯会议的纪要或逐字稿，自动整理成一条复盘
- **根据复盘优化**：用这家公司所有复盘更新准备材料，可撤销上一次更新（保留最近 5 版）

AI 调用经过 Supabase Edge Function 转发，API 密钥只存在 Supabase 里，不会出现在网页中。支持 OpenAI 和 Claude，填了哪家的密钥就用哪家（都填时默认 OpenAI）。

### 部署

1. 创建 API 密钥并预充少量额度：OpenAI 在 [platform.openai.com](https://platform.openai.com)，Claude 在 [Claude Console](https://console.anthropic.com)，二选一。
2. Supabase 后台 → **Edge Functions** → **Deploy a new function** → **Via Editor**，函数名填 `ai`，把 [`supabase/functions/ai/index.ts`](supabase/functions/ai/index.ts) 的内容整段粘贴进去，点 Deploy。
3. 进入这个函数的设置，关掉 **Enforce JWT Verification**（函数内部已自行校验登录状态）。
4. **Edge Functions → Secrets** 添加：
   - `OPENAI_API_KEY` 或 `ANTHROPIC_API_KEY`：第 1 步的密钥（二选一，必填）
   - `ALLOWED_EMAILS`：允许使用 AI 的登录邮箱，多个用英文逗号分隔（强烈建议，防止别人消耗你的额度）
   - `OPENAI_MODEL`：可选，默认 `gpt-6.1-terra`；`ANTHROPIC_MODEL`：可选，默认 `claude-sonnet-5-5`
   - `AI_PROVIDER`：可选，两个密钥都填时设为 `anthropic` 改用 Claude

### 费用

按 gpt-6.1-terra（输入 $1 / 输出 $5 每百万 token）估算：一场面试从生成准备材料、整理复盘到优化准备材料，合计约 $0.2–0.3；联网搜索每 1000 次 $10，生成一次最多搜 5 次。Supabase 免费额度足够个人使用。
