import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTarget } from '../src/config.mjs';
import { normalizeAweme } from '../src/read.mjs';

test('parseTarget keeps note kind for image posts', () => {
  const t = parseTarget('https://www.douyin.com/note/7711582381074287458');
  assert.equal(t.awemeId, '7711582381074287458');
  assert.equal(t.kind, 'note');
  assert.equal(t.url, 'https://www.douyin.com/note/7711582381074287458');
});

test('parseTarget keeps video kind and short links unresolved', () => {
  assert.equal(parseTarget('https://www.douyin.com/video/7711582381074287458').kind, 'video');
  const short = parseTarget('复制打开抖音 https://v.douyin.com/ZsAve8vJGDE/ 看看');
  assert.equal(short.awemeId, null);
  assert.equal(short.url, 'https://v.douyin.com/ZsAve8vJGDE/');
});

test('normalizeAweme marks image posts and builds note url', () => {
  const detail = normalizeAweme({
    aweme_id: '7711582381074287458',
    aweme_type: 2,
    desc: '成都到底什么工作能拿一万往上啊',
    author: { nickname: '爱吃榴莲的窝窝头' },
    statistics: { digg_count: 21, comment_count: 18 },
    images: [{ url_list: ['https://example.com/a.jpg'] }],
  });
  assert.equal(detail.isImagePost, true);
  assert.equal(detail.url, 'https://www.douyin.com/note/7711582381074287458');
  assert.deepEqual(detail.media.images, ['https://example.com/a.jpg']);
  assert.equal(detail.stats.diggCount, 21);
});
