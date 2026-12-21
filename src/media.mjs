import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CliError, withPage } from './browser.mjs';
import { DESKTOP_UA, PATHS, ensureStateDir } from './config.mjs';
import { openAndExtractVideoDetail } from './read.mjs';

function hasFfmpeg() {
  const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return res.status === 0;
}

function probeVideoDurationSec(videoPath) {
  const res = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
    { encoding: 'utf8' }
  );
  if (res.status === 0 && res.stdout) {
    const val = parseFloat(res.stdout.trim());
    if (Number.isFinite(val) && val > 0) return val;
  }
  return 0;
}

// 图文判定：isImagePost 且有图片即走图文分支。图文的 playUrl 是配乐/幻灯流，不为空，不能用 !playUrl 排除。
function isImagePostMedia(detail) {
  return Boolean(detail?.isImagePost && detail.media?.images?.length > 0);
}

function detectImageExt(body) {
  if (body.length >= 12 && body.subarray(0, 4).toString('ascii') === 'RIFF' && body.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (body[0] === 0xff && body[1] === 0xd8) return '.jpg';
  if (body[0] === 0x89 && body[1] === 0x50 && body[2] === 0x4e && body[3] === 0x47) return '.png';
  if (body.subarray(0, 3).toString('ascii') === 'GIF') return '.gif';
  return null;
}

function validateBody(body, expectedType, url) {
  const minBytes = expectedType === 'video' ? 10240 : 1024;
  if (!body || body.length < minBytes) {
    throw new CliError('DOWNLOAD_EMPTY', `下载内容过小 (${body?.length ?? 0} 字节)，疑似空响应`, { url });
  }
  if (expectedType === 'image' && !detectImageExt(body)) {
    throw new CliError('DOWNLOAD_INVALID', '下载内容不是有效图片（魔数校验失败）', { url });
  }
  if (expectedType === 'video') {
    const isFtyp = body.subarray(4, 8).toString('ascii') === 'ftyp';
    const isFlv = body.subarray(0, 3).toString('ascii') === 'FLV';
    if (!isFtyp && !isFlv) {
      throw new CliError('DOWNLOAD_INVALID', '下载内容不是有效视频（魔数校验失败）', { url });
    }
  }
}

function commitFile(destPath, body) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;
  fs.writeFileSync(partPath, body);
  fs.renameSync(partPath, destPath);
  return body.length;
}

async function fetchStreamWithContext(context, url, destPath, { expectedType } = {}) {
  const res = await context.request.get(url, {
    headers: {
      Referer: 'https://www.douyin.com/',
      'User-Agent': DESKTOP_UA,
    },
    timeout: 90000,
  });
  if (!res.ok()) {
    throw new CliError('DOWNLOAD_HTTP_ERROR', `下载媒体失败 (HTTP ${res.status()})`, { url });
  }
  const body = await res.body();
  validateBody(body, expectedType, url);
  return commitFile(destPath, body);
}

// 图片下载回退（反重力方案）：完整 url_list 轮询（浏览器上下文走代理优先，单条15秒快速失败）
// -> 直连 -> 换已知可用域名兜底。校验魔数后按真实格式定后缀。
function buildFallbackHostUrls(url) {
  const out = [];
  try {
    const u = new URL(url);
    for (const host of ['p3-pc-sign.douyinpic.com', 'p9-pc-sign.douyinpic.com']) {
      if (host === u.host) continue;
      const copy = new URL(u.toString());
      copy.host = host;
      out.push(copy.toString());
    }
  } catch {}
  return out;
}

async function downloadImage(context, urlOrList, destBasePath) {
  const headers = {
    Referer: 'https://www.iesdouyin.com/',
    'User-Agent': DESKTOP_UA,
    Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
  };
  const urls = (Array.isArray(urlOrList) ? urlOrList : [urlOrList]).filter(Boolean);
  const candidates = [...urls, ...urls.flatMap(buildFallbackHostUrls)];
  const errors = [];
  for (const url of candidates) {
    // 浏览器上下文（走出口代理，实测 p3-pc-sign 域名约1秒通，个别 p*-sign 节点会静默超时）
    try {
      const res = await context.request.get(url, { headers, timeout: 15000 });
      if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
      const body = await res.body();
      validateBody(body, 'image', url);
      const destPath = destBasePath + detectImageExt(body);
      commitFile(destPath, body);
      return destPath;
    } catch (err) {
      errors.push(`${new URL(url).host}: ${err.message.split('\n')[0]}`);
    }
  }
  // 直连兜底（境外环境通常不通，短超时）
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      validateBody(body, 'image', url);
      const destPath = destBasePath + detectImageExt(body);
      commitFile(destPath, body);
      return destPath;
    } catch (err) {
      errors.push(`直连 ${new URL(url).host}: ${err.message}`);
    }
  }
  throw new CliError('DOWNLOAD_IMAGE_FAILED', `图片下载失败（${errors.join('；')}）`, { url: urls[0] });
}

async function downloadImageList(context, detail, outDir, prefix) {
  fs.mkdirSync(outDir, { recursive: true });
  const lists = detail.media.imageUrlLists?.length
    ? detail.media.imageUrlLists
    : detail.media.images;
  const saved = [];
  for (let i = 0; i < lists.length; i++) {
    const base = path.join(outDir, `${prefix}-${String(i + 1).padStart(2, '0')}`);
    saved.push(await downloadImage(context, lists[i], base));
  }
  return saved;
}

async function fetchSubtitleTexts(context, captionTracks) {
  if (!Array.isArray(captionTracks) || captionTracks.length === 0) return [];
  const results = [];
  for (const track of captionTracks.slice(0, 2)) {
    if (!track.url) continue;
    try {
      const res = await context.request.get(track.url, {
        headers: { Referer: 'https://www.douyin.com/', 'User-Agent': DESKTOP_UA },
        timeout: 15000,
      });
      if (!res.ok()) continue;
      const text = await res.text();
      let cleanText = text;
      try {
        const json = JSON.parse(text);
        if (Array.isArray(json?.utterances)) {
          cleanText = json.utterances.map((u) => u.text).filter(Boolean).join('\n');
        }
      } catch {}
      results.push({ lang: track.lang, content: cleanText.trim() });
    } catch {}
  }
  return results;
}

export async function downloadVideo(input, { out, ...pageOpts } = {}) {
  ensureStateDir();
  return withPage(pageOpts, async (page, context) => {
    const { awemeId, detail } = await openAndExtractVideoDetail(page, input);

    if (isImagePostMedia(detail)) {
      const outDir = out ? path.resolve(out) : path.join(PATHS.downloadsDir, awemeId);
      const savedImages = await downloadImageList(context, detail, outDir, 'image');
      return {
        awemeId,
        type: 'images',
        desc: detail.desc,
        author: detail.author,
        files: savedImages,
      };
    }

    if (!detail.media.playUrl) {
      throw new CliError(
        'MEDIA_URL_NOT_FOUND',
        `未能提取到作品 ${awemeId} 的无水印视频直链（可能需要先登录或触发了验证）`
      );
    }

    const outPath = out
      ? path.resolve(out)
      : path.join(PATHS.downloadsDir, `${awemeId}.mp4`);

    const sizeBytes = await fetchStreamWithContext(context, detail.media.playUrl, outPath, { expectedType: 'video' });

    return {
      awemeId,
      type: 'video',
      desc: detail.desc,
      author: detail.author,
      stats: detail.stats,
      durationMs: detail.durationMs,
      filePath: outPath,
      sizeBytes,
    };
  });
}

// 供 Muse AI “看懂”视频：自动下载无水印原片 + 提取自带字幕/画面 OCR + 抽取关键帧分镜图 + 提取音频
export async function watchVideo(input, { outDir, frames = 6, ...pageOpts } = {}) {
  ensureStateDir();
  const frameCount = Math.max(2, Math.min(16, Number(frames) || 6));

  return withPage(pageOpts, async (page, context) => {
    const { awemeId, detail } = await openAndExtractVideoDetail(page, input);
    const workDir = outDir ? path.resolve(outDir) : path.join(PATHS.watchDir, awemeId);
    fs.mkdirSync(workDir, { recursive: true });

    const subtitles = await fetchSubtitleTexts(context, detail.media.captionTracks);

    // 图文作品直接保存全套图片供多模态阅读
    if (isImagePostMedia(detail)) {
      const imagePaths = await downloadImageList(context, detail, workDir, 'slide');
      return {
        awemeId,
        type: 'images',
        desc: detail.desc,
        author: detail.author,
        stats: detail.stats,
        ocrContent: detail.media.ocrContent,
        subtitles,
        framePaths: imagePaths,
        storyboardPath: imagePaths[0] || null,
        videoPath: null,
        audioPath: null,
      };
    }

    const videoPath = path.join(workDir, `${awemeId}.mp4`);
    if (!fs.existsSync(videoPath) || fs.statSync(videoPath).size < 1024) {
      if (!detail.media.playUrl) {
        throw new CliError('MEDIA_URL_NOT_FOUND', `未能提取到作品 ${awemeId} 的视频流地址`);
      }
      await fetchStreamWithContext(context, detail.media.playUrl, videoPath, { expectedType: 'video' });
    }

    const framePaths = [];
    let storyboardPath = null;
    let audioPath = null;

    if (hasFfmpeg()) {
      const durationSec =
        probeVideoDurationSec(videoPath) ||
        (detail.durationMs > 0 ? detail.durationMs / 1000 : 12);
      const interval = Math.max(0.5, durationSec / frameCount);

      const framePattern = path.join(workDir, 'frame-%02d.jpg');
      spawnSync(
        'ffmpeg',
        [
          '-y',
          '-i',
          videoPath,
          '-vf',
          `fps=1/${interval.toFixed(3)},scale=720:-2`,
          '-frames:v',
          String(frameCount),
          '-q:v',
          '3',
          framePattern,
        ],
        { stdio: 'ignore' }
      );

      for (let i = 1; i <= frameCount; i++) {
        const fp = path.join(workDir, `frame-${String(i).padStart(2, '0')}.jpg`);
        if (fs.existsSync(fp)) framePaths.push(fp);
      }

      // 合成一张多宫格分镜总览图，方便 Muse 读单张图即掌握全片镜头脉络
      const cols = Math.min(3, frameCount);
      const rows = Math.ceil(frameCount / cols);
      const candidateStoryboard = path.join(workDir, 'storyboard.jpg');
      const tileRes = spawnSync(
        'ffmpeg',
        [
          '-y',
          '-i',
          videoPath,
          '-vf',
          `fps=1/${interval.toFixed(3)},scale=480:-2,tile=${cols}x${rows}`,
          '-frames:v',
          '1',
          '-q:v',
          '3',
          candidateStoryboard,
        ],
        { stdio: 'ignore' }
      );
      if (tileRes.status === 0 && fs.existsSync(candidateStoryboard)) {
        storyboardPath = candidateStoryboard;
      }

      const candidateAudio = path.join(workDir, 'audio.mp3');
      const audioRes = spawnSync(
        'ffmpeg',
        ['-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', candidateAudio],
        { stdio: 'ignore' }
      );
      if (audioRes.status === 0 && fs.existsSync(candidateAudio)) {
        audioPath = candidateAudio;
      }
    } else {
      // 无 ffmpeg 环境兜底：直接在 Chromium 页面内拖动 <video> 时间轴逐帧截图
      const videoLoc = page.locator('video').first();
      if (await videoLoc.isVisible().catch(() => false)) {
        const dur = await page
          .evaluate(() => {
            const v = document.querySelector('video');
            if (!v) return 0;
            v.pause();
            return Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 10;
          })
          .catch(() => 10);

        for (let i = 0; i < frameCount; i++) {
          const t = ((i + 0.5) / frameCount) * dur;
          await page
            .evaluate((sec) => {
              const v = document.querySelector('video');
              if (!v) return;
              v.currentTime = sec;
            }, t)
            .catch(() => {});
          await page.waitForTimeout(450);
          const fp = path.join(workDir, `frame-${String(i + 1).padStart(2, '0')}.jpg`);
          await videoLoc.screenshot({ path: fp, type: 'jpeg', quality: 82 }).catch(() => {});
          if (fs.existsSync(fp)) framePaths.push(fp);
        }
      }
    }

    const metaPath = path.join(workDir, 'metadata.json');
    const summary = {
      awemeId,
      type: 'video',
      desc: detail.desc,
      createTime: detail.createTime,
      durationMs: detail.durationMs,
      author: detail.author,
      stats: detail.stats,
      ocrContent: detail.media.ocrContent,
      subtitles,
      videoPath,
      storyboardPath,
      framePaths,
      audioPath,
      ffmpegUsed: hasFfmpeg(),
    };
    fs.writeFileSync(metaPath, JSON.stringify(summary, null, 2), 'utf8');
    return summary;
  });
}
