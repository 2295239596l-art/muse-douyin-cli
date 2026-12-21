#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { authStatus, importCookie, loginQrcode, logout } from '../src/auth.mjs';
import {
  CliError,
  browserDaemonStatus,
  startBrowserDaemon,
  stopBrowserDaemon,
} from '../src/browser.mjs';
import { collectVideo, likeVideo, postComment } from '../src/interact.mjs';
import { downloadVideo, watchVideo } from '../src/media.mjs';
import { getVideoComments, getVideoDetail, searchVideos } from '../src/read.mjs';

const HELP_TEXT = `muse-douyin-cli (douyin) - 真实浏览器驱动的抖音 CLI (专为 Meta Muse 云电脑定制)

用法:
  douyin <command> [subcommand] [target] [options]

浏览器守护进程 (推荐在云电脑先启动，支持扫码驻留与毫秒级复用):
  douyin browser start [--port 9222] [--headed]
  douyin browser status [--port 9222]
  douyin browser stop [--port 9222]

登录态管理:
  douyin auth status
  douyin auth qrcode [-o ./qrcode.png] [--wait 0] [--headed]
  douyin auth import-cookie --cookie "<cookie字符串>" | --file ./cookie.txt
  douyin auth logout

搜索与读取:
  douyin search <关键词> [--limit 10] [--sort general|most_liked|latest]
  douyin video <分享口令|短链|作品ID>
  douyin comments <分享口令|短链|作品ID> [--limit 20]

看视频 (人工观看下载 / Muse AI 多模态看片拆解):
  douyin download <分享口令|短链|作品ID> [-o ./video.mp4]
  douyin watch <分享口令|短链|作品ID> [--frames 6] [--out-dir ./watch_out]

社交互动 (所有写操作必须显式加 --yes 才会真实执行，否则仅做安全预检):
  douyin like <分享口令|短链|作品ID> [--undo] [--yes]
  douyin collect <分享口令|短链|作品ID> [--undo] [--yes]
  douyin comment <分享口令|短链|作品ID> --text "<评论内容>" [--reply-to "<目标评论片段>"] [--yes]

通用选项:
  --headed        使用可视化有头浏览器窗口 (便于云电脑桌面手动过验证码)
  --pretty        格式化缩进输出 JSON (默认开启)
  -h, --help      显示帮助信息
`;

function printJson(payload, exitCode = 0) {
  const out = `${JSON.stringify(payload, null, 2)}\n`;
  if (!process.stdout.write(out)) {
    process.stdout.once('drain', () => process.exit(exitCode));
  } else {
    process.exit(exitCode);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      headed: { type: 'boolean', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
      undo: { type: 'boolean', default: false },
      limit: { type: 'string', short: 'l' },
      sort: { type: 'string', default: 'general' },
      out: { type: 'string', short: 'o' },
      'out-dir': { type: 'string' },
      frames: { type: 'string' },
      text: { type: 'string', short: 't' },
      'reply-to': { type: 'string' },
      cookie: { type: 'string' },
      file: { type: 'string', short: 'f' },
      port: { type: 'string' },
      wait: { type: 'string' },
    },
  });

  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const [cmd, subOrArg, ...rest] = positionals;
  const pageOpts = { headless: !values.headed };
  const port = values.port ? Number(values.port) : undefined;

  let data;

  switch (cmd) {
    case 'browser': {
      const sub = subOrArg || 'status';
      if (sub === 'start') {
        data = await startBrowserDaemon({ port, headed: Boolean(values.headed) });
      } else if (sub === 'stop') {
        data = await stopBrowserDaemon({ port });
      } else if (sub === 'status') {
        data = await browserDaemonStatus({ port });
      } else {
        throw new CliError('UNKNOWN_SUBCOMMAND', `未知 browser 子命令: ${sub}`);
      }
      break;
    }

    case 'auth': {
      const sub = subOrArg || 'status';
      if (sub === 'status') {
        data = await authStatus(pageOpts);
      } else if (sub === 'qrcode') {
        data = await loginQrcode({
          out: typeof values.out === 'string' ? values.out : undefined,
          waitSeconds: values.wait ? Number(values.wait) : 0,
          headed: Boolean(values.headed),
        });
      } else if (sub === 'import-cookie') {
        data = importCookie({
          cookie: typeof values.cookie === 'string' ? values.cookie : '',
          file: typeof values.file === 'string' ? values.file : '',
        });
      } else if (sub === 'logout') {
        data = logout();
      } else {
        throw new CliError('UNKNOWN_SUBCOMMAND', `未知 auth 子命令: ${sub}`);
      }
      break;
    }

    case 'search': {
      const keyword = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await searchVideos(keyword, {
        ...pageOpts,
        limit: values.limit ? Number(values.limit) : 10,
        sort: typeof values.sort === 'string' ? values.sort : 'general',
      });
      break;
    }

    case 'video': {
      const target = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await getVideoDetail(target, pageOpts);
      break;
    }

    case 'comments': {
      const target = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await getVideoComments(target, {
        ...pageOpts,
        limit: values.limit ? Number(values.limit) : 20,
      });
      break;
    }

    case 'download': {
      const target = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await downloadVideo(target, {
        ...pageOpts,
        out: typeof values.out === 'string' ? values.out : undefined,
      });
      break;
    }

    case 'watch': {
      const target = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await watchVideo(target, {
        ...pageOpts,
        frames: values.frames ? Number(values.frames) : 6,
        outDir: typeof values['out-dir'] === 'string' ? values['out-dir'] : undefined,
      });
      break;
    }

    case 'like': {
      const target = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await likeVideo(target, {
        ...pageOpts,
        undo: Boolean(values.undo),
        yes: Boolean(values.yes),
      });
      break;
    }

    case 'collect': {
      const target = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await collectVideo(target, {
        ...pageOpts,
        undo: Boolean(values.undo),
        yes: Boolean(values.yes),
      });
      break;
    }

    case 'comment': {
      const target = [subOrArg, ...rest].filter(Boolean).join(' ');
      data = await postComment(target, {
        ...pageOpts,
        text: typeof values.text === 'string' ? values.text : '',
        replyTo: typeof values['reply-to'] === 'string' ? values['reply-to'] : '',
        yes: Boolean(values.yes),
      });
      break;
    }

    default:
      throw new CliError('UNKNOWN_COMMAND', `未知命令: ${cmd} (运行 douyin --help 查看用法)`);
  }

  printJson({ ok: true, command: cmd, data }, 0);
}

main().catch((err) => {
  const code = err instanceof CliError ? err.code : 'INTERNAL_ERROR';
  const details = err instanceof CliError ? err.details : null;
  printJson(
    {
      ok: false,
      error: {
        code,
        message: err?.message || String(err),
        ...(details ? { details } : {}),
      },
    },
    1
  );
});
