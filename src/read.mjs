import {
  CliError,
  checkCaptcha,
  closeLoginPopupIfPresent,
  gotoTargetVideo,
  withPage,
} from './browser.mjs';
import { extractAwemeId } from './config.mjs';

export function pickNoWatermarkUrl(video) {
  if (!video) return '';
  const candidates = [];
  if (Array.isArray(video.bit_rate)) {
    for (const br of video.bit_rate) {
      if (Array.isArray(br?.play_addr?.url_list)) {
        candidates.push(...br.play_addr.url_list);
      }
    }
  }
  for (const field of ['play_addr_h264', 'play_addr_265', 'play_addr', 'download_addr']) {
    if (Array.isArray(video[field]?.url_list)) {
      candidates.push(...video[field].url_list);
    }
  }
  for (const raw of candidates) {
    if (!raw || typeof raw !== 'string' || raw.startsWith('blob:')) continue;
    const url = raw.startsWith('//') ? `https:${raw}` : raw;
    return url.replace('/playwm/', '/play/');
  }
  return '';
}

export function extractSubtitlesAndOcr(item) {
  const captions = [];
  const list = item?.video?.cla_info?.caption_infos;
  if (Array.isArray(list)) {
    for (const c of list) {
      const url = c?.url_list?.[0] || c?.url || '';
      if (url) captions.push({ lang: c.lang || 'zh', url });
    }
  }
  return {
    ocrContent: item?.seo_info?.ocr_content || '',
    captionTracks: captions,
  };
}

export function normalizeAweme(item) {
  if (!item || typeof item !== 'object') return null;
  const awemeId = String(item.aweme_id || item.awemeId || '');
  if (!awemeId) return null;
  const sub = extractSubtitlesAndOcr(item);
  const images = Array.isArray(item.images)
    ? item.images
        .map((img) => img?.url_list?.[0])
        .filter(Boolean)
    : [];

  return {
    awemeId,
    desc: item.desc || '',
    createTime: item.create_time ? new Date(item.create_time * 1000).toISOString() : null,
    durationMs: item.video?.duration || item.duration || 0,
    isImagePost: images.length > 0,
    url: `https://www.douyin.com/video/${awemeId}`,
    viewerState: {
      liked: item.user_digged === 1,
      collected: item.collect_stat === 1,
    },
    author: {
      nickname: item.author?.nickname || '',
      uid: item.author?.uid || '',
      secUid: item.author?.sec_uid || '',
      uniqueId: item.author?.unique_id || item.author?.short_id || '',
    },
    stats: {
      diggCount: item.statistics?.digg_count ?? 0,
      commentCount: item.statistics?.comment_count ?? 0,
      collectCount: item.statistics?.collect_count ?? 0,
      shareCount: item.statistics?.share_count ?? 0,
    },
    media: {
      cover:
        item.video?.origin_cover?.url_list?.[0] ||
        item.video?.cover?.url_list?.[0] ||
        images[0] ||
        '',
      playUrl: pickNoWatermarkUrl(item.video),
      images,
      musicTitle: item.music?.title || '',
      musicUrl: item.music?.play_url?.url_list?.[0] || '',
      ocrContent: sub.ocrContent,
      captionTracks: sub.captionTracks,
    },
  };
}

export function normalizeComment(c) {
  if (!c || typeof c !== 'object') return null;
  const cid = String(c.cid || '');
  if (!cid) return null;
  return {
    cid,
    text: c.text || '',
    createTime: c.create_time ? new Date(c.create_time * 1000).toISOString() : null,
    diggCount: c.digg_count ?? 0,
    replyCount: c.reply_comment_total ?? 0,
    ipLabel: c.ip_label || '',
    likedByMe: c.user_digged === 1,
    user: {
      nickname: c.user?.nickname || '',
      uid: c.user?.uid || '',
      secUid: c.user?.sec_uid || '',
    },
  };
}

const SORT_MAP = {
  general: '0',
  most_liked: '1',
  latest: '2',
};

export function extractSearchItemsFromPayload(payload) {
  const results = [];
  const seen = new Set();

  function pushRaw(raw) {
    const norm = normalizeAweme(raw);
    if (norm && !seen.has(norm.awemeId)) {
      seen.add(norm.awemeId);
      results.push(norm);
    }
  }

  function visitEntry(entry) {
    if (!entry || typeof entry !== 'object') return;
    if (entry.aweme_info) pushRaw(entry.aweme_info);
    if (entry.aweme_id && (entry.desc !== undefined || entry.video || entry.author)) {
      pushRaw(entry);
    }
    if (Array.isArray(entry.aweme_list)) {
      for (const item of entry.aweme_list) visitEntry(item);
    }
    if (Array.isArray(entry.sub_card_list)) {
      for (const sub of entry.sub_card_list) visitEntry(sub);
    }
    if (entry.card_info && typeof entry.card_info === 'object') {
      visitEntry(entry.card_info);
    }
    if (entry.aweme_mix_info?.aweme_info) {
      pushRaw(entry.aweme_mix_info.aweme_info);
    }
  }

  function visitRoot(root) {
    if (!root || typeof root !== 'object') return;
    if (Array.isArray(root.data)) {
      for (const entry of root.data) visitEntry(entry);
    }
    if (Array.isArray(root.aweme_list)) {
      for (const entry of root.aweme_list) visitEntry(entry);
    }
    if (Array.isArray(root.business_data)) {
      for (const entry of root.business_data) {
        if (entry?.data) visitEntry(entry.data);
        else visitEntry(entry);
      }
    }
  }

  if (typeof payload === 'string') {
    const text = payload.trim();
    if (!text) return results;
    try {
      visitRoot(JSON.parse(text));
      return results;
    } catch {}
    // 兼容抖音 search/stream 等 chunked/NDJSON/SSE 响应格式
    for (const line of text.split(/\r?\n/)) {
      const cleaned = line.trim().replace(/^data:\s*/, '');
      if (!cleaned || cleaned[0] !== '{') continue;
      try {
        visitRoot(JSON.parse(cleaned));
      } catch {}
    }
    return results;
  }

  visitRoot(payload);
  return results;
}

const SEARCH_API_RE = /\/aweme\/v[12]\/web\/.*search/i;

export async function searchVideos(keyword, { limit = 10, sort = 'general', ...pageOpts } = {}) {
  if (!keyword || !String(keyword).trim()) {
    throw new CliError('INVALID_ARGUMENT', '搜索关键词不能为空');
  }
  const sortType = SORT_MAP[sort] ?? '0';
  const maxItems = Math.max(1, Math.min(50, Number(limit) || 10));

  return withPage(pageOpts, async (page) => {
    const collected = new Map();
    const matchedSearchUrls = [];
    const pendingParses = [];

    page.on('response', (res) => {
      const url = res.url();
      if (!SEARCH_API_RE.test(url)) return;
      if (matchedSearchUrls.length < 15) matchedSearchUrls.push(url.split('?')[0]);
      const p = res
        .text()
        .then((text) => {
          for (const norm of extractSearchItemsFromPayload(text)) {
            if (!collected.has(norm.awemeId)) {
              collected.set(norm.awemeId, norm);
            }
          }
        })
        .catch(() => {});
      pendingParses.push(p);
    });

    const searchUrl = `https://www.douyin.com/search/${encodeURIComponent(
      String(keyword).trim()
    )}?type=video&sort_type=${sortType}`;

    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // 海外代理首次加载搜索页较慢，轮询等待首包数据或视频卡片渲染（最长 12s）
    const waitDeadline = Date.now() + 12000;
    while (Date.now() < waitDeadline) {
      await page.waitForTimeout(600);
      await checkCaptcha(page);
      await closeLoginPopupIfPresent(page);
      if (collected.size > 0) break;
      const hasCards = await page
        .evaluate(() =>
          Boolean(
            document.querySelector(
              'a[href*="/video/"], a[href*="modal_id="], [data-e2e="scroll-list"] li'
            )
          )
        )
        .catch(() => false);
      if (hasCards && matchedSearchUrls.length > 0 && pendingParses.length > 0) {
        await Promise.allSettled(pendingParses);
        if (collected.size > 0) break;
      }
    }

    await Promise.allSettled(pendingParses);

    for (let round = 0; round < 5 && collected.size < maxItems; round++) {
      await page.mouse.wheel(0, 1500);
      await page.waitForTimeout(1800);
      await Promise.allSettled(pendingParses);
      await checkCaptcha(page);
    }

    // DOM 兜底：兼容 /video/、/note/、modal_id= 及无直接 <a> 链接的卡片属性
    if (collected.size === 0) {
      const domItems = await page
        .evaluate(() => {
          const out = [];
          const seenIds = new Set();
          const pushItem = (id, text) => {
            if (!id || seenIds.has(id)) return;
            seenIds.add(id);
            out.push({ awemeId: id, text: (text || '').trim() });
          };
          const extractId = (str) => {
            if (!str) return null;
            const m = String(str).match(/\/(?:video|note)\/(\d{15,22})|[?&]modal_id=(\d{15,22})|aweme_id=(\d{15,22})/);
            return m ? m[1] || m[2] || m[3] : null;
          };

          const anchors = Array.from(
            document.querySelectorAll('a[href*="/video/"], a[href*="/note/"], a[href*="modal_id="]')
          );
          for (const a of anchors) {
            const id = extractId(a.getAttribute('href') || '');
            const card = a.closest('li') || a.parentElement;
            pushItem(id, card?.innerText || a.innerText || '');
          }

          if (out.length === 0) {
            const cards = Array.from(document.querySelectorAll('[data-e2e="scroll-list"] li, [id^="waterfall_item_"]'));
            for (const card of cards) {
              const idMatch = (card.id || '').match(/(\d{15,22})/);
              const dataVid = card.getAttribute('data-e2e-vid') || card.getAttribute('data-aweme-id');
              const id = (dataVid && /^\d{15,22}$/.test(dataVid) ? dataVid : null) || (idMatch ? idMatch[1] : null);
              pushItem(id, card.innerText || '');
            }
          }
          return out;
        })
        .catch(() => []);

      for (const item of domItems) {
        if (!collected.has(item.awemeId)) {
          const lines = item.text.split('\n').map((s) => s.trim()).filter(Boolean);
          collected.set(item.awemeId, {
            awemeId: item.awemeId,
            desc: lines[0] || '',
            createTime: null,
            durationMs: 0,
            isImagePost: false,
            url: `https://www.douyin.com/video/${item.awemeId}`,
            viewerState: { liked: false, collected: false },
            author: { nickname: lines.find((l) => l.startsWith('@'))?.slice(1) || '', uid: '', secUid: '', uniqueId: '' },
            stats: { diggCount: 0, commentCount: 0, collectCount: 0, shareCount: 0 },
            media: { cover: '', playUrl: '', images: [], musicTitle: '', musicUrl: '', ocrContent: '', captionTracks: [] },
          });
        }
      }
    }

    const items = Array.from(collected.values()).slice(0, maxItems);
    const result = {
      keyword,
      sort,
      count: items.length,
      items,
    };

    if (items.length === 0) {
      result.diagnostics = {
        pageUrl: page.url(),
        pageTitle: await page.title().catch(() => ''),
        matchedSearchApis: Array.from(new Set(matchedSearchUrls)),
      };
    }

    return result;
  });
}

export async function openAndExtractVideoDetail(page, input) {
  let detailRaw = null;

  const onResponse = async (res) => {
    const url = res.url();
    if (url.includes('/aweme/v1/web/aweme/detail')) {
      try {
        const json = await res.json();
        if (json?.aweme_detail) detailRaw = json.aweme_detail;
      } catch {}
    }
  };
  page.on('response', onResponse);

  try {
    const { awemeId, finalUrl } = await gotoTargetVideo(page, input);
    if (!finalUrl.includes(`/video/${awemeId}`) && !finalUrl.includes(`/note/${awemeId}`)) {
      await page.goto(`https://www.douyin.com/video/${awemeId}`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
    }

    const deadline = Date.now() + 5500;
    while (!detailRaw && Date.now() < deadline) {
      await page.waitForTimeout(400);
    }
    await checkCaptcha(page);
    await closeLoginPopupIfPresent(page);

    if (detailRaw) {
      return { awemeId, detail: normalizeAweme(detailRaw), raw: detailRaw };
    }

    // SSR / DOM 兜底提取（含 <video> 当前真实 src）
    const fallback = await page.evaluate((id) => {
      try {
        const renderScript = document.querySelector('#RENDER_DATA');
        if (renderScript?.textContent) {
          const decoded = decodeURIComponent(renderScript.textContent);
          const parsed = JSON.parse(decoded);
          for (const val of Object.values(parsed)) {
            if (val?.aweme?.detail) return { ssrDetail: val.aweme.detail };
          }
        }
      } catch {}

      const descEl =
        document.querySelector('[data-e2e="detail-video-info"] h1') ||
        document.querySelector('h1');
      const authorEl =
        document.querySelector('[data-e2e="detail-video-info"] [data-e2e="video-author-name"]') ||
        document.querySelector('[data-e2e="user-title"]');
      const videoSources = Array.from(document.querySelectorAll('video source, video'))
        .map((el) => el.getAttribute('src') || el.currentSrc || '')
        .filter((u) => u && !u.startsWith('blob:'));

      const diggEl = document.querySelector('[data-e2e="video-player-digg"]');
      const collectEl = document.querySelector('[data-e2e="video-player-collect"]');

      return {
        dom: {
          awemeId: id,
          desc: descEl?.textContent?.trim() || document.title.replace(/\s*-\s*抖音$/, ''),
          authorNickname: authorEl?.textContent?.trim() || '',
          playUrl: videoSources[0] || '',
          diggText: diggEl?.textContent?.trim() || '0',
          collectText: collectEl?.textContent?.trim() || '0',
        },
      };
    }, awemeId);

    if (fallback?.ssrDetail) {
      return {
        awemeId,
        detail: normalizeAweme(fallback.ssrDetail),
        raw: fallback.ssrDetail,
      };
    }

    const dom = fallback?.dom || {};
    return {
      awemeId,
      raw: null,
      detail: {
        awemeId,
        desc: dom.desc || '',
        createTime: null,
        durationMs: 0,
        isImagePost: false,
        url: `https://www.douyin.com/video/${awemeId}`,
        viewerState: { liked: false, collected: false },
        author: { nickname: dom.authorNickname || '', uid: '', secUid: '', uniqueId: '' },
        stats: { diggCount: dom.diggText || 0, commentCount: 0, collectCount: dom.collectText || 0, shareCount: 0 },
        media: {
          cover: '',
          playUrl: dom.playUrl ? (dom.playUrl.startsWith('//') ? `https:${dom.playUrl}` : dom.playUrl) : '',
          images: [],
          musicTitle: '',
          musicUrl: '',
          ocrContent: '',
          captionTracks: [],
        },
      },
    };
  } finally {
    page.off('response', onResponse);
  }
}

export async function getVideoDetail(input, pageOpts = {}) {
  return withPage(pageOpts, async (page) => {
    const { detail } = await openAndExtractVideoDetail(page, input);
    return detail;
  });
}

export async function getVideoComments(input, { limit = 20, ...pageOpts } = {}) {
  const maxItems = Math.max(1, Math.min(100, Number(limit) || 20));

  return withPage(pageOpts, async (page) => {
    const commentsMap = new Map();

    page.on('response', async (res) => {
      const url = res.url();
      if (url.includes('/aweme/v1/web/comment/list')) {
        try {
          const json = await res.json();
          const arr = json?.comments || [];
          for (const c of arr) {
            const norm = normalizeComment(c);
            if (norm && !commentsMap.has(norm.cid)) {
              commentsMap.set(norm.cid, norm);
            }
          }
        } catch {}
      }
    });

    const { awemeId } = await openAndExtractVideoDetail(page, input);

    const commentListLoc = page.locator('[data-e2e="comment-list"]').first();
    if (await commentListLoc.isVisible().catch(() => false)) {
      await commentListLoc.scrollIntoViewIfNeeded().catch(() => {});
    } else {
      await page.mouse.wheel(0, 700);
    }
    await page.waitForTimeout(1800);

    for (let round = 0; round < 5 && commentsMap.size < maxItems; round++) {
      if (await commentListLoc.isVisible().catch(() => false)) {
        const box = await commentListLoc.boundingBox().catch(() => null);
        if (box) {
          await page.mouse.move(box.x + box.width / 2, box.y + Math.min(200, box.height / 2));
        }
      }
      await page.mouse.wheel(0, 1100);
      await page.waitForTimeout(1400);
      await checkCaptcha(page);
    }

    if (commentsMap.size === 0) {
      const domComments = await page
        .evaluate(() => {
          const nodes = Array.from(document.querySelectorAll('[data-e2e="comment-item"]'));
          return nodes.map((el, idx) => {
            const text = (el.innerText || '').trim();
            const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
            return {
              cid: `dom-${idx + 1}`,
              nickname: lines[0] || '',
              text: lines[1] || text,
            };
          });
        })
        .catch(() => []);

      for (const dc of domComments) {
        commentsMap.set(dc.cid, {
          cid: dc.cid,
          text: dc.text,
          createTime: null,
          diggCount: 0,
          replyCount: 0,
          ipLabel: '',
          likedByMe: false,
          user: { nickname: dc.nickname, uid: '', secUid: '' },
        });
      }
    }

    const comments = Array.from(commentsMap.values()).slice(0, maxItems);
    return {
      awemeId: extractAwemeId(awemeId) || awemeId,
      count: comments.length,
      comments,
    };
  });
}
