import { CliError, checkCaptcha, withPage } from './browser.mjs';
import { parseTarget } from './config.mjs';
import { openAndExtractVideoDetail } from './read.mjs';

function buildDryRunResponse(action, preview) {
  return {
    executed: false,
    dryRun: true,
    action,
    preview,
    message: '写操作未执行（安全预检模式）。请先向用户确认操作内容，经同意后追加 `--yes` 参数正式执行。',
  };
}

async function ensureLoggedInOnPage(page, context) {
  const cookies = await context.cookies('https://www.douyin.com');
  const hasSession = cookies.some(
    (c) => (c.name === 'sessionid' || c.name === 'sessionid_ss' || c.name === 'sid_tt') && c.value
  );
  if (!hasSession) {
    throw new CliError(
      'AUTH_REQUIRED',
      '当前未登录抖音，无法执行点赞/收藏/评论。请先运行 `douyin auth qrcode` 扫码登录或导入 Cookie。'
    );
  }
}

// 视频页偶发卡在「视频数据加载中」不挂载控件：短等检测 + reload 重试（反重力方案）
async function waitActionButton(page, selector, label) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) {
      await page.waitForTimeout(1500);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    }
    const attached = await page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (attached) {
      await page.mouse.move(400, 300).catch(() => {});
      const btn = page.locator(`${selector}:visible`).first();
      try {
        await btn.waitFor({ state: 'visible', timeout: 8000 });
        return btn;
      } catch {}
    }
    if (attempt === 3) {
      const stuck = await page
        .getByText('视频数据加载中')
        .isVisible()
        .catch(() => false);
      throw new CliError(
        stuck ? 'PAGE_STUCK_LOADING' : 'ELEMENT_NOT_FOUND',
        stuck ? `视频页卡在加载中，${label}按钮未挂载` : `未在页面上找到${label}按钮`
      );
    }
  }
}

export async function likeVideo(input, { undo = false, yes = false, ...pageOpts } = {}) {
  const target = parseTarget(input);
  const actionLabel = undo ? 'unlike' : 'like';
  if (!yes) {
    return buildDryRunResponse(actionLabel, { target: target.url, undo });
  }

  return withPage(pageOpts, async (page, context) => {
    await ensureLoggedInOnPage(page, context);
    const { awemeId, detail } = await openAndExtractVideoDetail(page, input);

    if (!undo && detail.viewerState.liked) {
      return {
        executed: false,
        alreadyInState: true,
        awemeId,
        liked: true,
        message: '该作品当前已是点赞状态，跳过重复点击',
      };
    }
    if (undo && !detail.viewerState.liked) {
      return {
        executed: false,
        alreadyInState: true,
        awemeId,
        liked: false,
        message: '该作品当前尚未点赞，无需取消点赞',
      };
    }

    if (!page.url().includes(`/video/${awemeId}`)) {
      await page.goto(`https://www.douyin.com/video/${awemeId}`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      }).catch(() => {});
    }
    const btn = await waitActionButton(
      page,
      '[data-e2e="video-player-digg"], [data-e2e="detail-video-digg"]',
      '点赞'
    );

    const apiPromise = page
      .waitForResponse((res) => res.url().includes('/aweme/v1/web/commit/item/digg'), {
        timeout: 10000,
      })
      .catch(() => null);

    await btn.click({ timeout: 5000 });
    const apiRes = await apiPromise;
    await page.waitForTimeout(600);
    await checkCaptcha(page);

    if (apiRes) {
      const json = await apiRes.json().catch(() => ({}));
      if (json.status_code !== undefined && json.status_code !== 0) {
        throw new CliError(
          'API_REJECTED',
          `抖音服务端拒绝了点赞请求: ${json.status_msg || `status_code=${json.status_code}`}`,
          json
        );
      }
    } else {
      const loginModal = await page.locator('#login-full-panel').isVisible().catch(() => false);
      if (loginModal) {
        throw new CliError('AUTH_EXPIRED', '点击后弹出了登录框，当前登录态已失效，请重新扫码登录');
      }
    }

    return {
      executed: true,
      awemeId,
      desc: detail.desc,
      liked: !undo,
      apiVerified: Boolean(apiRes),
    };
  });
}

export async function collectVideo(input, { undo = false, yes = false, ...pageOpts } = {}) {
  const target = parseTarget(input);
  const actionLabel = undo ? 'uncollect' : 'collect';
  if (!yes) {
    return buildDryRunResponse(actionLabel, { target: target.url, undo });
  }

  return withPage(pageOpts, async (page, context) => {
    await ensureLoggedInOnPage(page, context);
    const { awemeId, detail } = await openAndExtractVideoDetail(page, input);

    if (!undo && detail.viewerState.collected) {
      return {
        executed: false,
        alreadyInState: true,
        awemeId,
        collected: true,
        message: '该作品当前已在收藏夹中，跳过重复点击',
      };
    }
    if (undo && !detail.viewerState.collected) {
      return {
        executed: false,
        alreadyInState: true,
        awemeId,
        collected: false,
        message: '该作品当前尚未收藏，无需取消收藏',
      };
    }

    if (!page.url().includes(`/video/${awemeId}`)) {
      await page.goto(`https://www.douyin.com/video/${awemeId}`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      }).catch(() => {});
    }
    await page.waitForTimeout(3000);
    const apiPromise = page
      .waitForResponse((res) => res.url().includes('/aweme/v1/web/aweme/collect'), {
        timeout: 15000,
      })
      .catch(() => null);

    // 快捷键 C 收藏（2026-12-21 实测触发 collect 接口），按钮点击兜底
    await page.keyboard.press('c').catch(() => {});
    const shortcutRes = await Promise.race([
      apiPromise,
      page.waitForTimeout(3000).then(() => null),
    ]);
    if (!shortcutRes) {
      const btn = await waitActionButton(
        page,
        '[data-e2e="video-player-collect"], [data-e2e="detail-video-collect"]',
        '收藏'
      );
      await btn.evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {});
      await btn.click({ timeout: 5000 });
    }
    const apiRes = await apiPromise;
    await page.waitForTimeout(600);
    await checkCaptcha(page);

    if (apiRes) {
      const json = await apiRes.json().catch(() => ({}));
      if (json.status_code !== undefined && json.status_code !== 0) {
        throw new CliError(
          'API_REJECTED',
          `抖音服务端拒绝了收藏请求: ${json.status_msg || `status_code=${json.status_code}`}`,
          json
        );
      }
    }

    return {
      executed: true,
      awemeId,
      desc: detail.desc,
      collected: !undo,
      apiVerified: Boolean(apiRes),
    };
  });
}

export async function postComment(
  input,
  { text, replyTo = '', yes = false, ...pageOpts } = {}
) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new CliError('INVALID_ARGUMENT', '评论内容 (--text) 不能为空');
  }
  const target = parseTarget(input);
  if (!yes) {
    return buildDryRunResponse(replyTo ? 'reply_comment' : 'post_comment', {
      target: target.url,
      text: cleanText,
      replyTo: replyTo || null,
    });
  }

  return withPage(pageOpts, async (page, context) => {
    await ensureLoggedInOnPage(page, context);
    const { awemeId, detail } = await openAndExtractVideoDetail(page, input);

    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(1200);

    // 若指定了 replyTo（可传评论内容片段或用户昵称片段），定位对应评论并点击“回复”
    if (replyTo) {
      const items = page.locator('[data-e2e="comment-item"]');
      const count = await items.count();
      let matched = false;
      for (let i = 0; i < count; i++) {
        const item = items.nth(i);
        const rawText = await item.innerText().catch(() => '');
        if (rawText.includes(replyTo)) {
          const replyBtn = item.locator('span:has-text("回复"), button:has-text("回复")').first();
          if (await replyBtn.isVisible().catch(() => false)) {
            await replyBtn.click();
            await page.waitForTimeout(600);
            matched = true;
            break;
          }
        }
      }
      if (!matched) {
        throw new CliError(
          'COMMENT_TARGET_NOT_FOUND',
          `未在当前已加载评论中找到匹配 "${replyTo}" 的回复目标`
        );
      }
    }

    const editorSelectors = [
      '[data-e2e="comment-input"] [contenteditable="true"]',
      '.comment-input-inner-container [contenteditable="true"]',
      '.public-DraftEditor-content[contenteditable="true"]',
      '[contenteditable="true"]',
    ];

    let editor = null;
    for (const sel of editorSelectors) {
      const loc = page.locator(sel).last();
      if (await loc.isVisible().catch(() => false)) {
        editor = loc;
        break;
      }
    }

    if (!editor) {
      const placeholder = page.locator('[data-e2e="comment-input"], text=留下你的精彩评论吧').first();
      if (await placeholder.isVisible().catch(() => false)) {
        await placeholder.click();
        await page.waitForTimeout(600);
        for (const sel of editorSelectors) {
          const loc = page.locator(sel).last();
          if (await loc.isVisible().catch(() => false)) {
            editor = loc;
            break;
          }
        }
      }
    }

    if (!editor) {
      throw new CliError('ELEMENT_NOT_FOUND', '未找到抖音评论输入框');
    }

    await editor.click();
    await page.waitForTimeout(300);
    await page.keyboard.type(cleanText, { delay: 30 });
    await page.waitForTimeout(400);

    const apiPromise = page
      .waitForResponse((res) => res.url().includes('/aweme/v1/web/comment/publish'), {
        timeout: 12000,
      })
      .catch(() => null);

    // 优先点击输入框右侧发送按钮，若不可见则回退 Enter 提交
    const submitBtn = page
      .locator(
        '[data-e2e="comment-post"], .commentInput-right-ct span:last-child, [data-e2e="comment-input"] svg'
      )
      .last();
    if (await submitBtn.isVisible().catch(() => false)) {
      await submitBtn.click().catch(async () => {
        await page.keyboard.press('Enter');
      });
    } else {
      await page.keyboard.press('Enter');
    }

    const apiRes = await apiPromise;
    await page.waitForTimeout(1000);
    await checkCaptcha(page);

    if (!apiRes) {
      throw new CliError(
        'COMMENT_NO_RESPONSE',
        '点击发送后未捕获到评论发布接口响应（可能登录态失效或触发了验证码）'
      );
    }

    const json = await apiRes.json().catch(() => ({}));
    if (json.status_code !== undefined && json.status_code !== 0) {
      throw new CliError(
        'API_REJECTED',
        `评论发送失败: ${json.status_msg || `status_code=${json.status_code}`}`,
        json
      );
    }

    return {
      executed: true,
      awemeId,
      desc: detail.desc,
      cid: json?.comment?.cid ? String(json.comment.cid) : null,
      text: json?.comment?.text || cleanText,
      replyTo: replyTo || null,
    };
  });
}
