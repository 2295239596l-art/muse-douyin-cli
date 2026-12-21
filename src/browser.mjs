import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
import {
  DESKTOP_UA,
  PATHS,
  ensureStateDir,
  extractAwemeId,
  loadSavedCookies,
  parseTarget,
  saveSecureFile,
} from './config.mjs';

export class CliError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.details = details;
  }
}

const DEFAULT_CDP_PORT = Number(process.env.DOUYIN_CDP_PORT || 9222);

export function getCdpUrl(port = DEFAULT_CDP_PORT) {
  return process.env.DOUYIN_CDP_URL || `http://127.0.0.1:${port}`;
}

export async function probeCdp(cdpUrl = getCdpUrl(), timeoutMs = 700) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cdpUrl.replace(/\/$/, '')}/json/version`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function startBrowserDaemon({ port = DEFAULT_CDP_PORT, headed = false } = {}) {
  ensureStateDir();
  const cdpUrl = `http://127.0.0.1:${port}`;
  const existing = await probeCdp(cdpUrl);
  if (existing) {
    return {
      running: true,
      alreadyRunning: true,
      port,
      cdpUrl,
      browser: existing.Browser,
      wsEndpoint: existing.webSocketDebuggerUrl,
    };
  }

  const executablePath = process.env.DOUYIN_CHROMIUM_PATH || chromium.executablePath();
  if (!fs.existsSync(executablePath)) {
    throw new CliError(
      'BROWSER_NOT_INSTALLED',
      `未找到 Chromium 可执行文件 (${executablePath})，请先运行: npx playwright install chromium`
    );
  }

  const proxy = process.env.DOUYIN_PROXY || process.env.HTTPS_PROXY || '';
  const args = [
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${PATHS.profileDir}`,
    `--user-agent=${DESKTOP_UA}`,
    '--window-size=1366,860',
    '--lang=zh-CN',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
  ];
  if (!headed) args.push('--headless=new');
  if (proxy) args.push(`--proxy-server=${proxy}`);
  args.push('about:blank');

  const child = spawn(executablePath, args, {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  const deadline = Date.now() + 8000;
  let info = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    info = await probeCdp(cdpUrl);
    if (info) break;
  }
  if (!info) {
    throw new CliError('BROWSER_START_FAILED', `常驻 Chromium 启动超时 (端口 ${port})`);
  }

  const meta = {
    pid: child.pid,
    port,
    cdpUrl,
    headed,
    startedAt: new Date().toISOString(),
  };
  saveSecureFile(PATHS.browserMeta, JSON.stringify(meta, null, 2));
  return {
    running: true,
    alreadyRunning: false,
    ...meta,
    browser: info.Browser,
    wsEndpoint: info.webSocketDebuggerUrl,
  };
}

export async function stopBrowserDaemon({ port = DEFAULT_CDP_PORT } = {}) {
  let meta = null;
  if (fs.existsSync(PATHS.browserMeta)) {
    try {
      meta = JSON.parse(fs.readFileSync(PATHS.browserMeta, 'utf8'));
    } catch {}
  }
  const targetPort = meta?.port || port;
  let killed = false;
  if (meta?.pid) {
    try {
      process.kill(meta.pid);
      killed = true;
    } catch {}
  }
  try {
    fs.rmSync(PATHS.browserMeta, { force: true });
  } catch {}
  const stillUp = await probeCdp(`http://127.0.0.1:${targetPort}`, 500);
  return { stopped: !stillUp, killedPid: killed ? meta.pid : null, port: targetPort };
}

export async function browserDaemonStatus({ port = DEFAULT_CDP_PORT } = {}) {
  const cdpUrl = getCdpUrl(port);
  const info = await probeCdp(cdpUrl);
  let meta = null;
  if (fs.existsSync(PATHS.browserMeta)) {
    try {
      meta = JSON.parse(fs.readFileSync(PATHS.browserMeta, 'utf8'));
    } catch {}
  }
  return {
    running: Boolean(info),
    cdpUrl,
    pid: meta?.pid || null,
    headed: meta?.headed ?? null,
    browser: info?.Browser || null,
  };
}

// 安全红线：一旦遇到验证码，立即停止并上抛，绝不尝试自动点击、等待绕过或破解。
export async function checkCaptcha(page) {
  const title = await page.title().catch(() => '');
  if (/验证码中间页|安全验证/.test(title)) {
    throw new CliError(
      'CAPTCHA_REQUIRED',
      '检测到抖音安全验证页面，已按安全规范停止操作。请在 Muse 云电脑可视化浏览器中手动完成验证后重试。',
      { url: page.url(), title }
    );
  }

  const hasCaptcha = await page
    .evaluate(() => {
      const selectors = [
        '#captcha_container',
        '.captcha_verify_container',
        'iframe[src*="verifycenter"]',
        'iframe[src*="rmc.bytedance.com"]',
        'iframe[src*="secsdk-captcha"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        if (rect.width > 20 && rect.height > 20 && style.display !== 'none' && style.visibility !== 'hidden') {
          return sel;
        }
      }
      return null;
    })
    .catch(() => null);

  if (hasCaptcha) {
    throw new CliError(
      'CAPTCHA_REQUIRED',
      '页面弹出了抖音滑块/图文验证码，已停止自动操作。请在 Muse 云电脑浏览器界面手动完成验证后重试。',
      { url: page.url(), selector: hasCaptcha }
    );
  }
}

export async function closeLoginPopupIfPresent(page) {
  await checkCaptcha(page);
  const closeSelectors = [
    '.dy-account-close',
    '[data-e2e="dy-login-close"]',
    '#login-full-panel .dy-account-close',
  ];
  for (const sel of closeSelectors) {
    const loc = page.locator(sel).first();
    if (await loc.isVisible().catch(() => false)) {
      await loc.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(300);
      break;
    }
  }
}

export async function persistStorageState(context) {
  try {
    const state = await context.storageState();
    saveSecureFile(PATHS.storageState, JSON.stringify(state, null, 2));
  } catch {}
}

export async function withPage(options, fn) {
  if (typeof options === 'function') {
    fn = options;
    options = {};
  }
  ensureStateDir();
  const {
    headless = process.env.DOUYIN_HEADED !== '1',
    preferCdp = true,
    keepPageOpen = false,
  } = options;

  const savedCookies = loadSavedCookies();
  const cdpUrl = getCdpUrl();
  const cdpInfo = preferCdp ? await probeCdp(cdpUrl) : null;

  if (cdpInfo) {
    const browser = await chromium.connectOverCDP(cdpUrl);
    const context = browser.contexts()[0] || (await browser.newContext({ userAgent: DESKTOP_UA, locale: 'zh-CN' }));
    if (savedCookies.length > 0) {
      await context.addCookies(savedCookies).catch(() => {});
    }
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    try {
      const result = await fn(page, context, { viaCdp: true });
      await persistStorageState(context);
      return result;
    } finally {
      if (!keepPageOpen) {
        await page.close().catch(() => {});
      }
      // CDP 模式下 browser.close() 仅断开客户端 WebSocket 连接，不会关闭常驻 Chromium 进程
      await browser.close().catch(() => {});
    }
  }

  const proxy = process.env.DOUYIN_PROXY || process.env.HTTPS_PROXY || '';
  const context = await chromium.launchPersistentContext(PATHS.profileDir, {
    headless,
    viewport: { width: 1366, height: 860 },
    userAgent: DESKTOP_UA,
    locale: 'zh-CN',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled'],
    ...(proxy ? { proxy: { server: proxy } } : {}),
  });

  if (savedCookies.length > 0) {
    await context.addCookies(savedCookies).catch(() => {});
  }

  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(25000);
  try {
    const result = await fn(page, context, { viaCdp: false });
    await persistStorageState(context);
    return result;
  } finally {
    await context.close().catch(() => {});
  }
}

export async function gotoTargetVideo(page, input) {
  const target = parseTarget(input);
  // v.douyin.com 短链偶发空响应（ERR_EMPTY_RESPONSE），重试一次再放弃；
  // 短链会先跳 iesdouyin 分享页、再跳 douyin.com/video|note/<id>，
  // 最终 URL 里带作品 ID 和类型（图文是 note，视频是 video）。
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (extractAwemeId(page.url())) break; // 已经跳到作品页，导航超时不算失败
      await page.waitForTimeout(1200);
    }
  }
  if (lastError && !extractAwemeId(page.url()) && !target.awemeId) {
    throw lastError;
  }
  await page.waitForTimeout(1500);
  await checkCaptcha(page);
  const finalUrl = page.url();
  const awemeId = extractAwemeId(finalUrl) || target.awemeId;
  if (!awemeId) {
    throw new CliError('VIDEO_ID_NOT_FOUND', `跳转后未能解析到作品 aweme_id: ${finalUrl}`);
  }
  const kind = finalUrl.includes(`/note/${awemeId}`)
    ? 'note'
    : finalUrl.includes(`/video/${awemeId}`)
      ? 'video'
      : target.kind;
  return { awemeId, finalUrl, kind };
}
