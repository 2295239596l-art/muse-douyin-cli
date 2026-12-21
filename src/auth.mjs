import fs from 'node:fs';
import path from 'node:path';
import {
  CliError,
  checkCaptcha,
  persistStorageState,
  startBrowserDaemon,
  withPage,
} from './browser.mjs';
import { PATHS, ensureStateDir, parseCookieString, saveSecureFile } from './config.mjs';

const AUTH_COOKIE_KEYS = new Set(['sessionid', 'sessionid_ss', 'sid_tt', 'uid_tt']);

export function importCookie({ cookie, file }) {
  let raw = cookie;
  if (!raw && file) {
    if (!fs.existsSync(file)) {
      throw new CliError('FILE_NOT_FOUND', `Cookie 文件不存在: ${file}`);
    }
    raw = fs.readFileSync(file, 'utf8');
  }
  const cookies = parseCookieString(raw);
  const state = { cookies, origins: [] };
  saveSecureFile(PATHS.storageState, JSON.stringify(state, null, 2));
  const authKeysFound = cookies.filter((c) => AUTH_COOKIE_KEYS.has(c.name)).map((c) => c.name);
  return {
    importedCount: cookies.length,
    hasSessionKey: authKeysFound.length > 0,
    authKeysFound,
    storagePath: PATHS.storageState,
  };
}

export function logout() {
  ensureStateDir();
  let removedState = false;
  if (fs.existsSync(PATHS.storageState)) {
    fs.rmSync(PATHS.storageState, { force: true });
    removedState = true;
  }
  if (fs.existsSync(PATHS.profileDir)) {
    fs.rmSync(PATHS.profileDir, { recursive: true, force: true });
  }
  ensureStateDir();
  return { loggedOut: true, removedState };
}

export async function authStatus(options = {}) {
  return withPage(options, async (page, context) => {
    let selfProfile = null;
    page.on('response', async (res) => {
      const url = res.url();
      if (url.includes('/aweme/v1/web/user/profile/self')) {
        try {
          const data = await res.json();
          if (data?.user) selfProfile = data.user;
        } catch {}
      }
    });

    await page.goto('https://www.douyin.com/user/self', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(2500);
    await checkCaptcha(page);

    const cookies = await context.cookies('https://www.douyin.com');
    const authCookies = cookies.filter((c) => AUTH_COOKIE_KEYS.has(c.name) && c.value);

    const domUser = await page
      .evaluate(() => {
        const nameEl =
          document.querySelector('[data-e2e="user-info"] h1') ||
          document.querySelector('h1');
        const loginModal = document.querySelector('#login-full-panel, .dy-account-close');
        return {
          nickname: nameEl ? nameEl.textContent?.trim() : null,
          hasLoginModal: Boolean(loginModal),
          path: location.pathname,
        };
      })
      .catch(() => ({ nickname: null, hasLoginModal: false, path: '' }));

    const loggedIn =
      Boolean(selfProfile?.uid) ||
      (authCookies.length > 0 && !domUser.hasLoginModal && Boolean(domUser.nickname));

    if (loggedIn) {
      await persistStorageState(context);
    }

    return {
      loggedIn,
      nickname: selfProfile?.nickname || (loggedIn ? domUser.nickname : null),
      uid: selfProfile?.uid || null,
      secUid: selfProfile?.sec_uid || null,
      uniqueId: selfProfile?.unique_id || selfProfile?.short_id || null,
      authCookies: authCookies.map((c) => c.name),
      cookieCount: cookies.length,
    };
  });
}

// 截取抖音登录二维码：自动确保常驻 Chromium 在后台保持该登录标签页打开，
// 主进程 3~5 秒内立即返回二维码图片路径，方便 Muse 把二维码直接发到聊天框供用户扫码。
export async function loginQrcode({
  out = path.join(PATHS.dir, 'douyin-login-qrcode.png'),
  waitSeconds = 0,
  headed = false,
} = {}) {
  await startBrowserDaemon({ headed });

  return withPage({ preferCdp: true, keepPageOpen: waitSeconds <= 0 }, async (page, context) => {
    await page.goto('https://www.douyin.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(2000);
    await checkCaptcha(page);

    const cookies = await context.cookies('https://www.douyin.com');
    const hasSession = cookies.some((c) => (c.name === 'sessionid' || c.name === 'sid_tt') && c.value);
    if (hasSession) {
      const check = await authStatus({ preferCdp: true });
      if (check.loggedIn) {
        return {
          loggedIn: true,
          alreadyLoggedIn: true,
          nickname: check.nickname,
          message: '当前已登录抖音，无需重复扫码',
        };
      }
    }

    const qrSelectors = [
      '#login-full-panel [aria-label*="二维码"] img',
      '#login-full-panel [aria-label*="QR"] img',
      '#login-full-panel img[src^="data:image"]',
      '[class*="qrcode"] img[src^="data:image"]',
      '[class*="web-login"] img[src^="data:image"]',
    ];

    const findVisibleQr = async () => {
      for (const sel of qrSelectors) {
        const loc = page.locator(sel).first();
        if (await loc.isVisible().catch(() => false)) return loc;
      }
      return null;
    };

    const loginBtnSelector = [
      '[data-e2e="dy-login-btn"]',
      'header button:has-text("登录")',
      'button:has-text("登录")',
      'header button:has-text("Log in")',
      'button:has-text("Log in")',
      'header button:has-text("Login")',
      'button:has-text("Login")',
      'button:has-text("Sign in")',
    ].join(', ');

    // 等待首页脱离骨架屏：最长 12s，直到出现二维码或登录按钮
    let qrLocator = await findVisibleQr();
    if (!qrLocator) {
      const waitDeadline = Date.now() + 12000;
      let clickedLogin = false;
      while (Date.now() < waitDeadline) {
        await checkCaptcha(page);
        qrLocator = await findVisibleQr();
        if (qrLocator) break;
        if (!clickedLogin) {
          const loginBtn = page.locator(loginBtnSelector).first();
          if (await loginBtn.isVisible().catch(() => false)) {
            await loginBtn.click({ timeout: 5000 }).catch(() => {});
            clickedLogin = true;
            await page.waitForTimeout(1500);
            continue;
          }
        }
        await page.waitForTimeout(600);
      }

      if (!qrLocator) {
        const qrTab = page.locator('text=/扫码登录|QR/i').first();
        if (await qrTab.isVisible().catch(() => false)) {
          await qrTab.click().catch(() => {});
          await page.waitForTimeout(1000);
        }
        qrLocator = await findVisibleQr();
      }
    }

    const outPath = path.resolve(out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    const panelLocator = page.locator('#login-full-panel, [class*="web-login"]').first();
    if (qrLocator) {
      if (await panelLocator.isVisible().catch(() => false)) {
        await panelLocator.screenshot({ path: outPath });
      } else {
        await qrLocator.screenshot({ path: outPath });
      }
    } else {
      await page.screenshot({ path: outPath, fullPage: false });
    }

    if (waitSeconds > 0) {
      const deadline = Date.now() + waitSeconds * 1000;
      while (Date.now() < deadline) {
        await page.waitForTimeout(2000);
        const nowCookies = await context.cookies('https://www.douyin.com');
        if (nowCookies.some((c) => (c.name === 'sessionid' || c.name === 'sid_tt') && c.value)) {
          await persistStorageState(context);
          return {
            loggedIn: true,
            qrcodePath: outPath,
            message: '扫码登录成功，登录态已保存',
          };
        }
      }
      return {
        loggedIn: false,
        qrcodePath: outPath,
        message: `等待扫码超时 (${waitSeconds}s)，请重新获取二维码`,
      };
    }

    return {
      loggedIn: false,
      qrcodeReady: Boolean(qrLocator),
      qrcodePath: outPath,
      message:
        '登录二维码已保存并在后台常驻浏览器保持待扫码状态。请用手机抖音 App 扫码确认后，运行 `douyin auth status` 校验并落盘登录态。',
    };
  });
}
