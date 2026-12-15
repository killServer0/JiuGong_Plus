/**
 * 九宫 Plus · 服务器配置
 *
 * 重点：
 *   - 优先级（命令行 > 环境变量 > 配置文件 > 默认）
 *   - 非法值要**明确报错**，不能静默用默认值（否则运维以为生效了其实没有）
 *   - 0 是合法值（端口 0 = 随机，上限 0 = 不限）
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  createStore,
  describeConfig,
  loadConfig,
  pickArgValue,
} from '../src/config.js';
import { FileRoomStore } from '../src/store.js';

/** 构造一个假的 readFile */
function fakeFs(files: Record<string, string>): (p: string) => string | null {
  return (p) => files[p] ?? null;
}

/** 无文件、无环境、无参数的基线 */
function baseline(argv: readonly string[] = [], env: Record<string, string> = {}) {
  return loadConfig(argv, env, () => null);
}

describe('pickArgValue', () => {
  it('--key=value 形式', () => {
    expect(pickArgValue(['--port=5181'], 'port')).toBe('5181');
  });

  it('--key value 形式', () => {
    expect(pickArgValue(['--port', '5181'], 'port')).toBe('5181');
  });

  it('--key 后面跟另一个选项时视为空值', () => {
    expect(pickArgValue(['--port', '--verbose'], 'port')).toBe('');
  });

  it('不存在返回 null', () => {
    expect(pickArgValue(['--other=1'], 'port')).toBeNull();
  });

  it('--key 在末尾没有值返回空串', () => {
    expect(pickArgValue(['--port'], 'port')).toBe('');
  });

  it('同名不混淆（port 不会匹配到 maxPort）', () => {
    expect(pickArgValue(['--maxPort=1'], 'port')).toBeNull();
  });
});

describe('默认配置', () => {
  it('没有任何配置源时用默认值', () => {
    const r = baseline();
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    expect(r.config.port).toBe(5181);
    expect(r.config.maxSpectators).toBe(10);
    expect(r.config.maxArchived).toBe(50);
    expect(r.config.dataDir).toBe('./jiugong-data');
    expect(r.config.source).toBe('default');
  });
});

describe('优先级', () => {
  it('命令行覆盖环境变量', () => {
    const r = loadConfig(['--maxSpectators=3'], { MAX_SPECTATORS: '7' }, () => null);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxSpectators).toBe(3);
  });

  it('环境变量覆盖配置文件', () => {
    const r = loadConfig(
      [],
      { MAX_SPECTATORS: '7' },
      fakeFs({ 'cfg.json': JSON.stringify({ maxSpectators: 2 }) }),
    );
    // 没指定 --config，所以文件不会被读；用 JIUQONG_CONFIG 指定
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxSpectators).toBe(7);
  });

  it('环境变量覆盖配置文件（显式指定配置文件）', () => {
    const r = loadConfig(
      ['--config=cfg.json'],
      { MAX_SPECTATORS: '7' },
      fakeFs({ 'cfg.json': JSON.stringify({ maxSpectators: 2 }) }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxSpectators).toBe(7);
  });

  it('配置文件在不被环境变量覆盖时生效', () => {
    const r = loadConfig(
      ['--config=cfg.json'],
      {},
      fakeFs({ 'cfg.json': JSON.stringify({ maxSpectators: 2, maxArchived: 9, port: 6000 }) }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.config.maxSpectators).toBe(2);
      expect(r.config.maxArchived).toBe(9);
      expect(r.config.port).toBe(6000);
      expect(r.config.source).toBe('args'); // 因为传了 --config
    }
  });
});

describe('命令行解析', () => {
  it('--port=0 合法（随机端口）', () => {
    const r = baseline(['--port=0']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.port).toBe(0);
  });

  it('--maxSpectators=0 合法（不限）', () => {
    const r = baseline(['--maxSpectators=0']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxSpectators).toBe(0);
  });

  it('--maxArchived=0 合法（不限）', () => {
    const r = baseline(['--maxArchived=0']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxArchived).toBe(0);
  });

  it('负数被拒', () => {
    const r = baseline(['--port=-1']);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('端口');
  });

  it('非数字被拒', () => {
    const r = baseline(['--port=abc']);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('abc');
  });

  it('带单位的数字被拒（12px）', () => {
    const r = baseline(['--port=12px']);
    expect(r.ok).toBe(false);
  });

  it('小数被拒', () => {
    const r = baseline(['--port=1.5']);
    expect(r.ok).toBe(false);
  });

  it('空值被拒', () => {
    const r = baseline(['--port=']);
    expect(r.ok).toBe(false);
  });

  it('--key value 形式也支持', () => {
    const r = baseline(['--maxSpectators', '4']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxSpectators).toBe(4);
  });
});

describe('环境变量解析', () => {
  it('PORT', () => {
    const r = baseline([], { PORT: '7000' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.port).toBe(7000);
  });

  it('MAX_SPECTATORS', () => {
    const r = baseline([], { MAX_SPECTATORS: '4' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxSpectators).toBe(4);
  });

  it('MAX_ARCHIVED', () => {
    const r = baseline([], { MAX_ARCHIVED: '20' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxArchived).toBe(20);
  });

  it('非法值被拒并指出变量名', () => {
    const r = baseline([], { MAX_SPECTATORS: 'none' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('MAX_SPECTATORS');
  });

  it('空字符串视为未设置', () => {
    const r = baseline([], { PORT: '' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.port).toBe(5181);
  });
});

describe('数据目录', () => {
  it('默认开启持久化', () => {
    const r = baseline();
    if (r.ok) expect(r.config.dataDir).toBe('./jiugong-data');
  });

  it('--dataDir=off 关闭持久化', () => {
    const r = baseline(['--dataDir=off']);
    if (r.ok) expect(r.config.dataDir).toBeNull();
  });

  it('--dataDir= 空串关闭持久化', () => {
    const r = baseline(['--dataDir=']);
    if (r.ok) expect(r.config.dataDir).toBeNull();
  });

  it('自定义目录', () => {
    const r = baseline(['--dataDir=/var/lib/jiugong']);
    if (r.ok) expect(r.config.dataDir).toBe('/var/lib/jiugong');
  });

  it('DATA_DIR 环境变量', () => {
    const r = baseline([], { DATA_DIR: '/tmp/jg' });
    if (r.ok) expect(r.config.dataDir).toBe('/tmp/jg');
  });
});

describe('loadConfig 返回结构', () => {
  it('多个错误合并报告', () => {
    const r = baseline(['--port=bad', '--maxSpectators=worse']);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('端口');
      expect(r.reason).toContain('观战者上限');
    }
  });

  it('配置文件不存在时不报错（可选增强）', () => {
    const r = loadConfig(['--config=/nope/missing.json'], {}, () => null);
    expect(r.ok).toBe(true);
  });

  it('配置文件是坏 JSON 时忽略', () => {
    const r = loadConfig(['--config=bad.json'], {}, fakeFs({ 'bad.json': '{not json' }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.maxSpectators).toBe(DEFAULT_CONFIG.maxSpectators);
  });
});

describe('createStore', () => {
  it('dataDir 为 null 时返回 null', () => {
    const r = baseline(['--dataDir=off']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(createStore(r.config)).toBeNull();
  });

  it('有 dataDir 时返回 FileRoomStore', () => {
    const r = baseline(['--dataDir=/tmp/x']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(createStore(r.config)).toBeInstanceOf(FileRoomStore);
  });
});

describe('describeConfig', () => {
  it('0 值显示为「不限」/「随机分配」', () => {
    const lines = describeConfig({
      port: 0,
      maxSpectators: 0,
      maxArchived: 0,
      dataDir: null,
      trustProxy: false,
      source: 'args',
    });
    const text = lines.join('\n');
    expect(text).toContain('随机分配');
    expect(text).toContain('不限');
    expect(text).toContain('不持久化');
  });

  it('正常值显示数字', () => {
    const lines = describeConfig({
      port: 5181,
      maxSpectators: 10,
      maxArchived: 50,
      dataDir: './data',
      trustProxy: true,
      source: 'env',
    });
    const text = lines.join('\n');
    expect(text).toContain('5181');
    expect(text).toContain('10 人');
    expect(text).toContain('50 场');
    expect(text).toContain('env');
  });


describe('trustProxy 配置', () => {
  it('默认关闭（直连模式）', () => {
    const r = baseline();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.trustProxy).toBe(false);
  });

  it('--trustProxy 开启', () => {
    const r = baseline(['--trustProxy']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.trustProxy).toBe(true);
  });

  it('--trustProxy=false 显式关闭', () => {
    const r = baseline(['--trustProxy=false']);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.trustProxy).toBe(false);
  });

  it('TRUST_PROXY 环境变量', () => {
    const r = baseline([], { TRUST_PROXY: 'true' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.trustProxy).toBe(true);
  });

  it('TRUST_PROXY=0 视为关闭', () => {
    const r = baseline([], { TRUST_PROXY: '0' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.trustProxy).toBe(false);
  });

  it('配置文件里的布尔值', () => {
    const r = loadConfig(
      ['--config=cfg.json'],
      {},
      fakeFs({ 'cfg.json': JSON.stringify({ trustProxy: true }) }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.trustProxy).toBe(true);
  });

  it('describeConfig 显示是否信任反代', () => {
    const on = describeConfig({
      port: 1,
      maxSpectators: 1,
      maxArchived: 1,
      dataDir: null,
      trustProxy: true,
      source: 'args',
    }).join('\n');
    expect(on).toContain('X-Forwarded-For');

    const off = describeConfig({
      port: 1,
      maxSpectators: 1,
      maxArchived: 1,
      dataDir: null,
      trustProxy: false,
      source: 'args',
    }).join('\n');
    expect(off).toContain('直连');
  });
});
});
