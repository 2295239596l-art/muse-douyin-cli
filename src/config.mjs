import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STATE_DIR = process.env.DOUYIN_HOME || path.join(os.homedir(), '.muse-douyin');

export const PATHS = {
  dir: STATE_DIR,
  profileDir: path.join(STATE_DIR, 'chromium-profile'),
  storageState: path.join(STATE_DIR, 'storage-state.json'),
  downloadsDir: path.join(STATE_DIR, 'downloads'),
  watchDir: path.join(STATE_DIR, 'watch'),
  browserMeta: path.join(STATE_DIR, 'browser-daemon.json'),
};

export const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export function ensureStateDir() {
  for (const dir of [PATHS.dir, PATHS.profileDir, PATHS.downloadsDir, PATHS.watchDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(PATHS.dir, 0o700);
    } catch {}
  }
}

export function saveSecureFile(filePath, content) {
  ensureStateDir();
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {}
  }
}

export function extractAwemeId(text) {
  if (!text) return null;
  const str = String(text).trim();
  if (/^\d{15,22}$/.test(str)) return str;
  const patterns = [
    /\/video\/(\d{15,22})/,
    /\/note\/(\d{15,22})/,
    /[?&]modal_id=(\d{15,22})/,
    /aweme_id=(\d{15,22})/,
  ];
  for (const re of patterns) {
    const m = str.match(re);
    if (m) return m[1];
  }
  return null;
}

export function parseTarget(input) {
  if (!input || !String(input).trim()) {
    throw new Error('缺少抖音视频链接、分享口令或作品 ID');
  }
  const raw = String(input).trim();
  const awemeId = extractAwemeId(raw);
  if (awemeId) {
    // 图文作品是 /note/，视频是 /video/；只给裸 ID 时类型未知，先按 video 打开，
    // 详情抽不到时 read.mjs 会走图文分享页兜底。
    const kind = /\/note\/\d{15,22}/.test(raw)
      ? 'note'
      : /\/video\/\d{15,22}/.test(raw)
        ? 'video'
        : null;
    return { awemeId, kind, url: `https://www.douyin.com/${kind || 'video'}/${awemeId}` };
  }
  const urlMatch = raw.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i);
  if (urlMatch) {
    const cleanUrl = urlMatch[0].replace(/[.,;:!?)'"\]]+$/, '');
    return { awemeId: extractAwemeId(cleanUrl), kind: null, url: cleanUrl };
  }
  throw new Error(`无法从输入中识别抖音链接或作品 ID: ${raw}`);
}

export function parseCookieString(rawCookie) {
  if (!rawCookie || !String(rawCookie).trim()) {
    throw new Error('Cookie 字符串为空');
  }
  const cleaned = String(rawCookie)
    .trim()
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/[\r\n]+/g, '; ');

  const map = new Map();
  for (const part of cleaned.split(';')) {
    const piece = part.trim();
    if (!piece) continue;
    const eq = piece.indexOf('=');
    if (eq <= 0) continue;
    const name = piece.slice(0, eq).trim();
    const value = piece.slice(eq + 1).trim();
    if (!name || !value) continue;
    map.set(name, {
      name,
      value,
      domain: '.douyin.com',
      path: '/',
      httpOnly: false,
      secure: true,
      sameSite: 'None',
    });
  }
  if (map.size === 0) {
    throw new Error('未能解析出任何有效的 key=value Cookie 项');
  }
  return Array.from(map.values());
}

export function loadSavedCookies() {
  const cookies = [];
  if (fs.existsSync(PATHS.storageState)) {
    try {
      const state = JSON.parse(fs.readFileSync(PATHS.storageState, 'utf8'));
      if (Array.isArray(state.cookies)) cookies.push(...state.cookies);
    } catch {}
  }
  if (process.env.DOUYIN_COOKIE) {
    try {
      cookies.push(...parseCookieString(process.env.DOUYIN_COOKIE));
    } catch {}
  }
  return cookies;
}
