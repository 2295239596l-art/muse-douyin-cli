---
name: douyin-cli
description: >
  通过云电脑本地安装的真实浏览器驱动命令行工具 `douyin` 操作抖音（Douyin）：
  支持扫码/Cookie 登录、搜索抖音视频、查看作品详情与评论列表、下载无水印视频、抽取视频关键帧与字幕供 AI 看懂视频内容，以及点赞、收藏、发评论/回复评论。
  当用户提到“抖音”、“搜抖音视频”、“看这条抖音讲了什么”、“下载抖音无水印视频”、“抓抖音评论”、“给抖音点赞/收藏/发评论”时调用此技能。
license: MIT
compatibility: Linux (Meta Muse Secure VM), Node.js >= 18.18, Playwright Chromium, optional ffmpeg
metadata:
  author: custom
  version: "0.1.0"
---

# 抖音 CLI (`douyin`) 操作手册

本技能通过真实 Chromium 浏览器会话驱动抖音网页端（`douyin.com`），所有命令均返回标准 JSON（`{ ok: true, data: ... }` 或 `{ ok: false, error: { code, message } }`）。

## 1. 安全与合规铁律（必须严格遵守）

1. **写操作必须二次确认**：执行点赞（`like`）、收藏（`collect`）、发评论/回复（`comment`）前，**必须先向用户展示目标视频标题与拟执行内容**，获得用户明确同意后，才可附加 `--yes` 参数执行。
2. **严禁绕过或破解验证码**：当命令返回 `error.code === "CAPTCHA_REQUIRED"` 时，立即停止重试，切勿编写任何脚本点击或绕过验证码；请启动有头模式（`douyin browser stop && douyin browser start --headed`）并提示用户在云电脑可视化浏览器画面中手动完成验证。
3. **凭证保密**：不要将用户的 Cookie 明文打印到对话回复或写入代码仓库，登录态统一存放在 `~/.muse-douyin/`（`0600` 权限）。

## 2. 首次使用与扫码登录流程

1. 启动后台常驻浏览器（复用登录态、毫秒级打开页面）：
   ```bash
   douyin browser start
   douyin auth status
   ```
2. 若 `loggedIn: false`，生成登录二维码图片并立即把图片展示给用户扫码：
   ```bash
   douyin auth qrcode -o /tmp/douyin-qr.png
   ```
   - 该命令会在 3~5 秒内返回 `/tmp/douyin-qr.png` 并在后台保留待扫码页面；
   - 将 `/tmp/douyin-qr.png` 直接发送给用户，请用户打开手机抖音扫码并确认；
   - 用户告知“扫好了”之后，运行 `douyin auth status` 确认 `loggedIn: true` 并自动持久化登录态。
3. （备选）若用户直接提供了浏览器 Cookie，可写入临时私密文件后导入并立即删除原临时文件：
   ```bash
   douyin auth import-cookie --file /tmp/dy_cookie.txt && rm -f /tmp/dy_cookie.txt
   ```

## 3. 常用只读与看视频工作流

### 搜索抖音视频
```bash
# sort 可选: general (综合) | most_liked (最多点赞) | latest (最新发布)
douyin search "关键词" --limit 10 --sort general
```

### 查看单个作品详情（支持直接粘贴抖音分享口令、v.douyin.com 短链或 19 位作品 ID）
```bash
douyin video "https://v.douyin.com/xxxx/"
```

### 读取视频热门/最新评论
```bash
douyin comments "https://v.douyin.com/xxxx/" --limit 20
```

### 给用户下载无水印原片观看
```bash
douyin download "https://v.douyin.com/xxxx/" -o /tmp/douyin-video.mp4
```
下载完成后可将 `/tmp/douyin-video.mp4` 发送或挂载给用户直接播放。

### 让 AI 自己“看懂”视频画面与口播内容（`watch`）
当用户问“帮我看看这条抖音视频拍了什么/讲了什么/帮我拆解镜头和文案”时：
```bash
douyin watch "https://v.douyin.com/xxxx/" --frames 6 --out-dir /tmp/dy-watch
```
执行后读取返回的 JSON：
- 先看 `desc`（标题文案）、`ocrContent`（画面文字）、`subtitles`（官方字幕文本）；
- 再用视觉/读图工具查看 `storyboardPath`（多宫格关键帧总览图）或 `framePaths` 中的单帧高清图，即可完整还原视频画面内容；如无字幕且需听口播，可对 `audioPath` 做语音转写。

## 4. 社交互动命令（需用户确认后加 `--yes`）

```bash
# 点赞 / 取消点赞
douyin like "作品链接或ID" --yes
douyin like "作品链接或ID" --undo --yes

# 收藏 / 取消收藏
douyin collect "作品链接或ID" --yes
douyin collect "作品链接或ID" --undo --yes

# 发表评论 / 回复某条评论
douyin comment "作品链接或ID" --text "评论内容" --yes
douyin comment "作品链接或ID" --text "回复内容" --reply-to "目标评论文字或昵称片段" --yes
```

## 本机部署备注（2026-12-21 实测）
- 云电脑出口代理带账密，Chromium 不支持该格式且不认出口代理证书。运行 `douyin` 前必须设置：
  `export DOUYIN_PROXY="http://127.0.0.1:18080" DOUYIN_CHROMIUM_PATH="$HOME/workspace/douyin-cli-fix/chromium-wrapper.sh"`
  其中 18080 是本机无认证转发层（`~/workspace/douyin-cli-fix/auth_proxy.py`，重启后需重新拉起），wrapper 给 Chromium 加 `--ignore-certificate-errors`。
- 2026-12-21 更新包已修复：命令输出后自动退出、英文 Login 兼容、search 拦截放宽；实测 search 无畏契约 返回5条、28秒自动退出。
- 2026-12-21 图文作品已修复（本地已装、待推 GitHub）：`douyin video` 支持图文短链/裸ID，桌面 detail 抽不到时走移动端分享页 SSR（`_ROUTER_DATA`）兜底，返回标题/作者/图片列表/统计；实测「成都到底什么工作能拿一万往上啊」短链33秒抽全、裸ID 6秒、普通视频无回归。图片原图走代理下载仍可能超时，链接本身能拿到。

## 抖音网页版快捷键（2026-12-21 设置里核实）
互动：Z赞/取消、C收藏/取消、G关注、F作者主页、X评论、V复制分享口令、P推荐给朋友、R不感兴趣
功能：N相关推荐、B弹幕、J清屏、K自动连播、Y网页全屏、H全屏、L稍后再看、U小窗
播放（固定）：Shift+/-音量、↑↓翻页、←→快进快退（长按→2倍速）、空格暂停
实测：详情页按C触发collect接口收藏成功；X是评论不是收藏。like/collect优先快捷键Z/C，按钮点击兜底。
设置入口在左下角六边形图标；默认首页精选频道、深色模式、在线状态开（部分人可见）、未读红点开、AI抖音入口开。
