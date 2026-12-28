# DaDadriver

中东短期带车司机求职平台：完全免费、免注册。司机发布基本信息 + WhatsApp，顾客/企业浏览筛选后点 WhatsApp 直接对话（页面不显示电话号码）。

功能：四语切换（中文 / English / العربية / اردو，阿语和乌尔都语自动 RTL）、中东八国（沙特、阿联酋、卡塔尔、科威特、巴林、阿曼、埃及、约旦）、按国家/城市/结算方式/国籍/车型/驾龄筛选、期望结算（日结/周结/月结可多选 + 各自金额，货币随国家）、可工作日期范围、本人/车辆照片、管理后台审核/删除 + 自动审核开关。

技术栈：Node.js（>=22）零依赖单文件服务（`server.js`）+ 单页前端（`public/index.html`）。不需要 `npm install`。

数据存储：
- 设置了 `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` 时用 Turso（libSQL）免费数据库，数据持久保存（**线上部署强烈建议**）。
- 没设置时用本地 SQLite 文件 `data.db`（本地测试用；在 Render 免费层文件系统是临时的，重启/重新部署后数据会丢）。
- 照片在浏览器端压缩后以 base64 存进数据库（每张上限约 900KB，服务端会拒绝更大的）。免费层够用；量大以后可换对象存储（如 Cloudflare R2 免费层）。

---

## 本地运行

```bash
cd dadadriver
ADMIN_PASSWORD=你的管理密码 node server.js
# 打开 http://localhost:3000
```

管理后台在页面底部「我的/管理」，输入 `ADMIN_PASSWORD` 进入，可审核/删除司机帖子、开关自动审核。

---

## 免费部署（推荐组合：Render 免费层 + Turso 免费数据库）

预计生成的链接形式：`https://dadadriver.onrender.com`（名字被占时平台会加后缀）。以后买了域名（如 dadadriver.com）可在 Render 里免费绑定。

注意：Render 免费层闲置约 15 分钟会休眠，第一次打开要等约 30–60 秒唤醒；之后正常。

### 第 1 步：注册 Turso 并建免费数据库（约 5 分钟）

1. 打开 https://turso.tech ，点 **Sign up**，用 GitHub 或邮箱注册（免费）。
2. 登录后点 **Create Database**，名字填 `dadadriver`，区域随便选（离中东近的如 Frankfurt），点创建。
3. 进入这个数据库页面，找到 **Database URL**（形如 `libsql://dadadriver-xxxx.turso.io`），复制保存。
4. 在数据库页面找 **Create Token / Auth Token**，生成一个 token，复制保存（只显示一次）。

### 第 2 步：把代码放到 GitHub（约 5 分钟）

Render 免费部署需要从 GitHub 仓库拉代码。

1. 打开 https://github.com 注册/登录，点右上角 **+ → New repository**，仓库名填 `dadadriver`，选 **Private** 或 Public 都可，点 **Create repository**。
2. 把本文件夹（`dadadriver/` 里的全部文件）上传到仓库：仓库页面点 **uploading an existing file**，把文件拖进去，点 **Commit changes**。
   （不要上传 `.env` 和 `data.db`；`.gitignore` 已排除它们，网页拖拽时手动别选这两个。）

### 第 3 步：在 Render 创建免费服务（约 5 分钟）

1. 打开 https://render.com ，点 **Get Started**，用 GitHub 账号注册/登录并授权 Render 访问仓库。
2. 点 **New + → Web Service**，选择刚才的 `dadadriver` 仓库。
3. 设置填写：
   - **Name**：`dadadriver`（这决定链接 `https://dadadriver.onrender.com`）
   - **Runtime / Language**：Node
   - **Build Command**：`echo ok`（本项目零依赖，不需要构建）
   - **Start Command**：`node server.js`
   - **Instance Type / Plan**：选 **Free**
4. 在 **Environment Variables**（环境变量）里添加三条：
   - `ADMIN_PASSWORD` = 你自己定的管理后台密码（强一点，自己记住）
   - `TURSO_DATABASE_URL` = 第 1 步复制的 Database URL
   - `TURSO_AUTH_TOKEN` = 第 1 步生成的 token
5. 点 **Create Web Service / Deploy**，等几分钟，页面显示 **Live** 后，顶部就是你的公开链接，点开就能用、能到处发。

以后改代码：把新文件上传到 GitHub 仓库，Render 会自动重新部署；数据在 Turso 里，不受影响。

### 备选平台

- **Railway**（railway.app）：免费额度制，步骤类似：New Project → Deploy from GitHub repo → 填同样的三个环境变量 → Settings 里 Generate Domain 生成链接。
- **Vercel / Netlify**：更适合纯前端；本项目是 Node 服务 + 数据库，优先用 Render/Railway。
- 正式版：买域名（dadadriver.com 待注册商确认，年费约 50–100 里亚尔）+ 服务器后，同一套代码直接部署，把域名绑定到 Render 服务即可，数据不用迁移。

---

## 环境变量一览

| 变量 | 必填 | 说明 |
|---|---|---|
| `ADMIN_PASSWORD` | 是 | 管理后台密码。不设置则后台不可用（返回 503），不会裸奔 |
| `TURSO_DATABASE_URL` | 线上建议 | Turso 数据库 URL，`libsql://...` |
| `TURSO_AUTH_TOKEN` | 线上建议 | Turso 访问 token |
| `DB_PATH` | 否 | 本地 SQLite 路径，默认 `./data.db` |
| `PORT` | 否 | 平台自动注入，本地默认 3000 |

## 说明

- 首次启动自动建表并预置 6 条标注「示例」的司机（沙特 + 阿联酋），方便看效果；上线后在管理后台删除即可。
- WhatsApp 号码只用于生成 `wa.me` 跳转链接，页面上不显示；但点开 WhatsApp 后对方能看到司机号码，这是 WhatsApp 本身的机制。
- 司机提交默认待审核；管理后台打开「自动审核通过」后提交即上架。
