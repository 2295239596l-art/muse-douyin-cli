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
  const imageUrlLists = Array.isArray(item.images)
    ? item.images
        .map((img) => (Array.isArray(img?.url_list) ? img.url_list.filter(Boolean) : []))
        .filter((list) => list.length > 0)
    : [];
  const images = imageUrlLists.map((list) => list[0]);

  const isImagePost = images.length > 0 || item.aweme_type === 2;
  return {
    awemeId,
    desc: item.desc || '',
    createTime: item.create_time ? new Date(item.create_time * 1000).toISOString() : null,
    durationMs: item.video?.duration || item.duration || 0,
    isImagePost,
    url: `https://www.douyin.com/${isImagePost ? 'note' : 'video'}/${awemeId}`,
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
      imageUrlLists,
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

export async function searchVideos(keyword, { limit = 10, sort = 'general', __retried = false, ...pageOpts } = {}) {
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

    if (items.length === 0) {
      result.explicitEmpty = await page
        .evaluate(() => /暂时没有找到相关|换个关键词试试|没有找到相关视频/.test(document.body?.innerText || ''))
        .catch(() => false);
    }

    return result;
  }).then(async (result) => {
    // 偶发 count 0（页面时序）命令内自动重试 1 次，真无结果不重试
    if (result.count === 0 && !result.explicitEmpty && !__retried) {
      await new Promise((r) => setTimeout(r, 800 + Math.floor(Math.random() * 500)));
      const retry = await searchVideos(keyword, { limit, sort, __retried: true, ...pageOpts });
      retry.retried = true;
      return retry;
    }
    if (__retried) result.retried = true;
    return result;
  });
}

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

// 图文作品在桌面网页端是空白壳页，detail 接口也不返回；但移动端分享页
// iesdouyin.com/share/note/<id>/ 是 SSR，window._ROUTER_DATA 里有完整
// 作品数据（标题/作者/图片列表/统计）。桌面 UA 打开分享页会被重定向回
// 空白壳，所以临时用 CDP 把 UA 换成移动端，抽完再恢复。
export async function extractFromSharePage(page, awemeId, kind = 'note') {
  // 用新开的页面抽：复用已打开桌面作品页的 page 时，UA 覆盖不生效，
  // 分享页会拿到空白壳（2026-12-21 实测）。
  const sharePage = await page.context().newPage().catch(() => page);
  let cdp = null;
  try {
    cdp = await sharePage.context().newCDPSession(sharePage);
    await cdp.send('Network.setUserAgentOverride', { userAgent: MOBILE_UA });
  } catch {
    cdp = null;
  }
  try {
    await sharePage
      .goto(`https://www.iesdouyin.com/share/${kind}/${awemeId}/`, {
        waitUntil: 'commit',
        timeout: 30000,
      })
      .catch(() => {});
    // 分享页是流式 SSR，_ROUTER_DATA 在文档末尾；走代理时整页要 30 秒以上
    // 才流完，轮询窗口给足 60 秒（2026-12-21 实测 15 秒不够）。
    const deadline = Date.now() + 60000;
    let routerReadyPolls = 0;
    while (Date.now() < deadline) {
      const probe = await sharePage
        .evaluate((id) => {
          const loader = window._ROUTER_DATA?.loaderData || {};
          let routerReady = false;
          for (const pageData of Object.values(loader)) {
            const list = pageData?.videoInfoRes?.item_list;
            if (Array.isArray(list)) {
              routerReady = true;
              const hit = list.find((it) => String(it?.aweme_id) === String(id));
              if (hit) return { item: hit, routerReady };
            }
          }
          const text = document.body?.innerText || '';
          const notFound = /作品不存在|视频不存在|已删除|不可见|页面不存在/.test(text);
          return { item: null, routerReady, notFound };
        }, awemeId)
        .catch(() => null);
      if (probe?.item) return probe.item;
      if (probe?.notFound) return null;
      // _ROUTER_DATA 已到但没有目标作品：流式 SSR 可能还没写完，再等几轮就快速失败，
      // 避免不存在的 ID 在两种分享页各等满 60 秒。
      if (probe?.routerReady) {
        routerReadyPolls += 1;
        if (routerReadyPolls >= 6) return null;
      }
      await sharePage.waitForTimeout(600);
    }
    return null;
  } finally {
    if (cdp) {
      await cdp
        .send('Network.setUserAgentOverride', { userAgent: '' })
        .catch(() => {});
      await cdp.detach().catch(() => {});
    }
    if (sharePage !== page) await sharePage.close().catch(() => {});
  }
}

function isUsableDetail(detail) {
  if (!detail) return false;
  return Boolean(
    detail.desc ||
      detail.author?.nickname ||
      detail.media?.playUrl ||
      detail.media?.images?.length
  );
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
    const { awemeId, finalUrl, kind } = await gotoTargetVideo(page, input);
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

    if (detailRaw && isUsableDetail(normalizeAweme(detailRaw))) {
      return { awemeId, detail: normalizeAweme(detailRaw), raw: detailRaw };
    }

    // 图文作品（或 detail 接口给了空壳）走移动端分享页 SSR 兜底。
    // 类型未知（裸 ID）时先试 note，再试 video。
    const shareKinds = kind === 'video' ? ['video', 'note'] : ['note', 'video'];
    for (const shareKind of shareKinds) {
      const shareRaw = await extractFromSharePage(page, awemeId, shareKind);
      if (shareRaw && isUsableDetail(normalizeAweme(shareRaw))) {
        return { awemeId, detail: normalizeAweme(shareRaw), raw: shareRaw };
      }
      // 不 break：裸 ID 打开的是 /video/ 地址、类型判断可能错，
      // 第一种分享页抽不到时再试另一种（只在失败时多花时间）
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
        document.querySelector('[data-e2e="user-title"]') ||
        document.querySelector('a[href*="/user/"]');
      const videoSources = Array.from(document.querySelectorAll('video source, video'))
        .map((el) => el.getAttribute('src') || el.currentSrc || '')
        .filter((u) => u && !u.startsWith('blob:'));

      const diggEl = document.querySelector('[data-e2e="video-player-digg"]');
      const collectEl = document.querySelector('[data-e2e="video-player-collect"]');

      return {
        dom: {
          awemeId: id,
          desc: descEl?.textContent?.trim() || document.title.replace(/\s*-\s*抖音$/, ''),
          authorNickname: (() => {
            const t = authorEl?.textContent?.trim() || '';
            return ['我的', '关注', '粉丝', '登录', '首页', '推荐'].includes(t) || t.length > 40 ? '' : t;
          })(),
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
    if (!dom.desc && !dom.authorNickname && !dom.playUrl) {
      throw new CliError(
        'VIDEO_NOT_FOUND',
        `作品不存在或不可见（detail 接口与分享页均无数据）: ${awemeId}`,
        { awemeId }
      );
    }
    const missing = [];
    if (!dom.authorNickname) missing.push('author');
    if (!dom.playUrl) missing.push('playUrl');
    return {
      awemeId,
      raw: null,
      detail: {
        ...(missing.length ? { partial: true, missing, source: 'dom' } : {}),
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
    let lastHasMore = null;
    let pagesFetched = 0;

    page.on('response', async (res) => {
      const url = res.url();
      if (url.includes('/aweme/v1/web/comment/list')) {
        try {
          const json = await res.json();
          pagesFetched += 1;
          if (json?.has_more !== undefined) lastHasMore = Boolean(json.has_more);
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

    const maxRounds = Math.max(10, Math.ceil(maxItems / 5) + 5);
    let noNewRounds = 0;
    for (let round = 0; round < maxRounds && commentsMap.size < maxItems; round++) {
      if (lastHasMore === false) break;
      const beforeSize = commentsMap.size;
      const beforePages = pagesFetched;
      // 滚真正可滚动的祖先容器 + 最后一条评论 scrollIntoView + wheel 兜底
      await page
        .evaluate(() => {
          const list = document.querySelector('[data-e2e="comment-list"]');
          let scroller = document.scrollingElement;
          let el = list;
          while (el) {
            const style = getComputedStyle(el);
            if (['auto', 'scroll', 'overlay'].includes(style.overflowY) && el.scrollHeight > el.clientHeight + 5) {
              scroller = el;
              break;
            }
            el = el.parentElement;
          }
          if (scroller) scroller.scrollTop = scroller.scrollHeight;
          const items = document.querySelectorAll('[data-e2e="comment-item"]');
          items[items.length - 1]?.scrollIntoView({ block: 'end' });
        })
        .catch(() => {});
      if (await commentListLoc.isVisible().catch(() => false)) {
        const box = await commentListLoc.boundingBox().catch(() => null);
        if (box) {
          await page.mouse.move(box.x + box.width / 2, box.y + Math.min(200, box.height / 2));
        }
      }
      await page.mouse.wheel(0, 1100);
      await page
        .waitForResponse((res) => res.url().includes('/aweme/v1/web/comment/list'), { timeout: 3000 })
        .catch(() => null);
      await page.waitForTimeout(600);
      await checkCaptcha(page);
      if (commentsMap.size === beforeSize && pagesFetched === beforePages) {
        noNewRounds += 1;
        if (noNewRounds >= 3) break;
      } else {
        noNewRounds = 0;
      }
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
