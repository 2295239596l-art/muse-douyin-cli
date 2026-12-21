# muse-douyin-cli（Meta Muse 云电脑专用抖音 CLI + Skill）

针对 2026 年 12 月抖音官方 `douyin-open-cli` 权限大幅回收后的现状，本项目基于 **Playwright 真实 Chromium 浏览器会话 + 网络响应拦截 + `[data-e2e]` 交互验证**，让 **Meta Muse 云电脑（Linux Secure VM）** 直接通过 `douyin` 命令行完成：

- **扫码/Cookie 登录持久化**：`douyin auth qrcode` 直接把登录二维码截成图片发到 Muse 聊天框，手机抖音扫一次长期复用；
- **搜索视频 / 作品详情 / 评论列表**：`douyin search`、`douyin video`、`douyin comments`；
- **看视频（人工看 + AI 看）**：
  - `douyin download`：提取无水印高清 MP4（或图文图集）发到对话直接看；
  - `douyin watch`：自动下载无水印原片 + 提取字幕/画面文字 + `ffmpeg` 抽取关键帧分镜图（`storyboard.jpg`）与音频，让 Muse AI 真正看懂画面和口播内容；
- **点赞 / 收藏 / 发评论 / 回复评论**：`douyin like`、`douyin collect`、`douyin comment`（带 `--yes` 二次确认护栏 + 服务端接口回包校验）。

---

## 一键装进 Meta Muse 云电脑（2 步完成）

### 第 1 步：把打包好的便携包拖进 Meta Muse 聊天框
在文件资源管理器中找到本目录已生成的安装包：
`C:\Users\Administrator\.gemini\antigravity\scratch\muse-douyin-cli\dist\muse-douyin-cli-bundle.tar.gz`

把它**直接拖进 Meta Muse 桌面端聊天输入框**作为附件上传。

### 第 2 步：粘贴下面这段提示词发给 Muse
```text
请帮我在你的云电脑里部署我刚上传的 `muse-douyin-cli-bundle.tar.gz`：
1. 解压到临时目录并运行里面的 `bash scripts/install-muse.sh` 完成全局 `douyin` 命令和 Chromium 安装；
2. 将解压目录中的 `skill/douyin-cli/SKILL.md` 保存为你自己的持久化 Skill（名称 `douyin-cli`），以后我让你操作抖音时都按该 Skill 调用 `douyin` CLI；
3. 安装完成后，执行 `douyin browser start` 和 `douyin auth qrcode -o /tmp/douyin-qr.png`，把生成的 `/tmp/douyin-qr.png` 登录二维码图片发给我扫码登录。
```

---

## 扫码后在 Muse 里的日常对话示例

- **搜视频**：「帮我在抖音搜一下最近最多点赞的 5 条“ESP32 桌面小电视”视频」
- **让 Muse 看视频**：「帮我看看这条抖音拍了什么画面、讲了什么核心观点：`https://v.douyin.com/xxxx/`」
- **下载无水印原片**：「把上面第 2 条视频下载无水印版发给我看」
- **看评论并互动**：「拉一下这条视频前 15 条热评，然后帮我给视频点个赞、写一条走心的评论（发之前先给我确认）」

---

## 注意事项与排障
- **遇到验证码（`CAPTCHA_REQUIRED`）**：海外云电脑 IP 首次访问抖音可能触发滑块验证。本工具严守安全规范**绝不自动破解/绕过验证码**；遇到时只需让 Muse 执行 `douyin browser stop && douyin browser start --headed` 并在 Muse 云电脑的可视化浏览器窗口手动滑一下验证即可恢复正常。
- **可选代理**：如果你有国内代理节点，可在云电脑设置环境变量 `export DOUYIN_PROXY="http://ip:port"` 降低海外 IP 触发验证码概率。
