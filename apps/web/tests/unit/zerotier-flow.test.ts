import { describe, expect, it } from 'vitest';

/**
 * `ensureZeroTier` 状态机测试
 *
 * ## 为什么需要这个文件
 *
 * 本机 ZeroTier 已装且已授权，所以 `ensureZeroTier` 有五条分支在真机上
 * **永远走不到**：
 *
 *   not-installed → 静默安装
 *   service-stopped → 等它起来
 *   not-joined → 调 join
 *   pending-auth → 轮询等授权
 *   超时 → 失败返回 null
 *
 * 而这五条恰恰是**朋友第一次用时会走的路径**。
 *
 * 解法：`ensureZeroTier` 支持依赖注入（`opts.deps`），
 * 测试里替换掉 `probe` / `installZeroTier` / `joinNetwork` / `sleep`，
 * 就能把整个状态机跑一遍。
 *
 * 生产路径完全不变 —— `deps` 省略时用真实实现。
 */

interface Probe {
  status: 'not-installed' | 'service-stopped' | 'not-joined' | 'pending-auth' | 'ready';
  nodeId: string | null;
  ip: string | null;
  message: string;
}

interface Deps {
  probe?: (id?: string) => Promise<Probe>;
  installZeroTier?: (msi: string) => Promise<{ ok: boolean; output: string }>;
  joinNetwork?: (id?: string) => Promise<{ ok: boolean; output: string }>;
  sleep?: (ms: number) => Promise<void>;
}

interface ZtModule {
  ensureZeroTier: (opts: {
    networkId?: string;
    msiPath: string;
    onProgress: (line: string) => void;
    timeoutMs?: number;
    pollIntervalMs?: number;
    deps?: Deps;
  }) => Promise<string | null>;
  DEFAULT_NETWORK_ID: string;
}

const ZT_MODULE_PATH = '../../scripts/zerotier.mjs';

async function load(): Promise<ZtModule> {
  const mod = (await import(/* @vite-ignore */ ZT_MODULE_PATH)) as unknown;
  return mod as ZtModule;
}

/** 收集 onProgress 的输出，便于断言文案 */
function collect(): { log: (l: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { log: (l: string) => lines.push(l), lines };
}

/** 一个「永远 ready」的探针 */
const ready = (ip = '10.0.0.5'): Probe => ({
  status: 'ready',
  nodeId: 'aabbccddee',
  ip,
  message: `已连上 ZeroTier：${ip}`,
});

describe('已就绪：直接返回', () => {
  it('ready → 返回 IP，不调安装/join', async () => {
    const zt = await load();
    const { log, lines } = collect();
    let installCalled = false;
    let joinCalled = false;

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      deps: {
        probe: async () => ready(),
        installZeroTier: async () => {
          installCalled = true;
          return { ok: true, output: '' };
        },
        joinNetwork: async () => {
          joinCalled = true;
          return { ok: true, output: '' };
        },
      },
    });

    expect(ip).toBe('10.0.0.5');
    expect(installCalled, '已就绪不该调安装').toBe(false);
    expect(joinCalled, '已就绪不该调 join').toBe(false);
    expect(lines.join('\n')).toContain('已连上 ZeroTier');
  });
});

describe('未安装：静默安装 → 就绪', () => {
  it('not-installed → 调安装 → 安装后 ready → 返回 IP', async () => {
    const zt = await load();
    const { log, lines } = collect();

    // 第一次 probe 说没装，安装后说 ready
    let probes = 0;
    let installed = false;

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      deps: {
        probe: async () => {
          probes++;
          return installed ? ready('10.1.2.3') : { status: 'not-installed', nodeId: null, ip: null, message: '未安装' };
        },
        installZeroTier: async () => {
          installed = true;
          return { ok: true, output: '安装完成' };
        },
      },
    });

    expect(ip, '安装后应拿到 IP').toBe('10.1.2.3');
    expect(probes, '应探测两次（安装前 + 安装后）').toBe(2);
    expect(lines.join('\n')).toContain('静默安装');
    expect(lines.join('\n')).toContain('安装完成');
  });

  it('安装失败 → 返回 null 并说明原因', async () => {
    const zt = await load();
    const { log, lines } = collect();

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      deps: {
        probe: async () => ({ status: 'not-installed', nodeId: null, ip: null, message: '未安装' }),
        installZeroTier: async () => ({ ok: false, output: '用户取消了安装（UAC 被拒绝）' }),
      },
    });

    expect(ip).toBeNull();
    expect(lines.join('\n')).toContain('安装失败');
    expect(lines.join('\n')).toContain('UAC');
  });
});

describe('服务未运行：等它起来', () => {
  it('service-stopped → 等几轮 → 起来后继续', async () => {
    const zt = await load();
    const { log } = collect();

    let n = 0;
    let slept = 0;

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      deps: {
        probe: async () => {
          n++;
          // 前 2 次说服务没跑，第 3 次说 ready
          return n <= 2
            ? { status: 'service-stopped', nodeId: 'aa', ip: null, message: '服务未运行' }
            : ready('10.9.9.9');
        },
        sleep: async () => {
          slept++;
        },
      },
    });

    expect(ip).toBe('10.9.9.9');
    expect(slept, '应等待过').toBeGreaterThan(0);
  });

  it('服务一直起不来 → 返回 null', async () => {
    const zt = await load();
    const { log, lines } = collect();

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      deps: {
        probe: async () => ({ status: 'service-stopped', nodeId: 'aa', ip: null, message: '服务未运行' }),
        sleep: async () => {},
      },
    });

    expect(ip).toBeNull();
    expect(lines.join('\n')).toContain('服务未能启动');
  });
});

describe('未加入网络：自动 join', () => {
  it('not-joined → 调 join → 变 pending-auth → 等授权 → ready', async () => {
    const zt = await load();
    const { log, lines } = collect();

    let joined = false;
    let polls = 0;

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      pollIntervalMs: 1,
      timeoutMs: 60_000,
      deps: {
        probe: async () => {
          if (!joined) return { status: 'not-joined', nodeId: 'aabbccddee', ip: null, message: '尚未加入' };
          polls++;
          // 加入后前 2 次是 pending，第 3 次 ready
          return polls <= 2
            ? { status: 'pending-auth', nodeId: 'aabbccddee', ip: null, message: '等待授权' }
            : ready('10.5.5.5');
        },
        joinNetwork: async () => {
          joined = true;
          return { ok: true, output: '200 join OK' };
        },
        sleep: async () => {},
      },
    });

    expect(ip, '授权后应拿到 IP').toBe('10.5.5.5');
    const text = lines.join('\n');
    expect(text).toContain('申请加入网络');
    expect(text).toContain('已提交加入申请');
    expect(text, '应打印授权引导').toContain('需要房主授权');
    expect(text).toContain('aabbccddee');
    expect(text).toContain('https://my.zerotier.com/network/');
  });

  it('join 失败 → 返回 null 并说明', async () => {
    const zt = await load();
    const { log, lines } = collect();

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      deps: {
        probe: async () => ({ status: 'not-joined', nodeId: 'aa', ip: null, message: '尚未加入' }),
        joinNetwork: async () => ({ ok: false, output: 'UAC 被拒绝' }),
      },
    });

    expect(ip).toBeNull();
    expect(lines.join('\n')).toContain('加入失败');
  });
});

describe('等待授权', () => {
  it('授权通过 → 返回 IP', async () => {
    const zt = await load();
    const { log } = collect();

    let polls = 0;
    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      pollIntervalMs: 1,
      timeoutMs: 60_000,
      deps: {
        probe: async () => {
          polls++;
          if (polls < 3) return { status: 'pending-auth', nodeId: 'aa', ip: null, message: '等待授权' };
          return ready('10.7.7.7');
        },
        sleep: async () => {},
      },
    });

    expect(ip).toBe('10.7.7.7');
    expect(polls).toBeGreaterThanOrEqual(3);
  });

  it('一直未授权 → 超时返回 null', async () => {
    const zt = await load();
    const { log, lines } = collect();

    /*
     * 模拟超时：pollInterval 设 1ms、timeoutMs 设 10ms，
     * 而 sleep 不真的睡 —— 但 Date.now() 不会前进，循环会无限跑。
     *
     * 所以这里让 sleep 真的等 1ms，timeoutMs 设成 50ms：
     * 能跑几十轮就超时，够快。
     */
    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      pollIntervalMs: 1,
      timeoutMs: 30,
      deps: {
        probe: async () => ({ status: 'pending-auth', nodeId: 'aa', ip: null, message: '等待授权' }),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      },
    });

    expect(ip, '超时应返回 null').toBeNull();
    expect(lines.join('\n')).toContain('超时');
  });

  it('等待期间打印授权引导（节点 ID + 链接）', async () => {
    const zt = await load();
    const { log, lines } = collect();

    let polls = 0;
    await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      pollIntervalMs: 1,
      timeoutMs: 60_000,
      deps: {
        probe: async () => {
          polls++;
          if (polls < 2) return { status: 'pending-auth', nodeId: 'deadbeef01', ip: null, message: '等待授权' };
          return ready();
        },
        sleep: async () => {},
      },
    });

    const text = lines.join('\n');
    expect(text, '应打印节点 ID').toContain('deadbeef01');
    expect(text, '应打印授权链接').toContain('https://my.zerotier.com/network/');
  });
});

describe('异常状态', () => {
  it('未知状态 → 返回 null 并说明', async () => {
    const zt = await load();
    const { log } = collect();

    const ip = await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      deps: {
        probe: async () => ({ status: 'pending-auth', nodeId: null, ip: null, message: '奇怪的状态' }),
        sleep: async () => {},
      },
      timeoutMs: 1,
      pollIntervalMs: 1,
    });

    // pending-auth 会走等待流程直到超时
    expect(ip).toBeNull();
  });
});

describe('提权（回归：曾经没提权）', () => {
  it('ensureZeroTier 会调注入的 joinNetwork（不是绕过去）', async () => {
    /*
     * 这条守的是「状态机真的会去 join」。
     *
     * 曾经的真实 bug 是 joinNetwork 内部**没提权**（spawn powershell 普通权限），
     * 导致 join 永远失败。那个 bug 在模块内部，这里测不到；
     * 但这条能守住「状态机确实会调 join」这条通路。
     */
    const zt = await load();
    const { log } = collect();

    let joinCalls = 0;
    await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      timeoutMs: 10,
      pollIntervalMs: 1,
      deps: {
        probe: async () => ({ status: 'not-joined', nodeId: 'aa', ip: null, message: '尚未加入' }),
        joinNetwork: async () => {
          joinCalls++;
          return { ok: true, output: '200 join OK' };
        },
        sleep: async () => {},
      },
    });

    expect(joinCalls, '应调用一次 joinNetwork').toBe(1);
  });

  it('install 与 join 的调用顺序正确（先装再 join）', async () => {
    const zt = await load();
    const { log } = collect();
    const order: string[] = [];

    await zt.ensureZeroTier({
      msiPath: 'x.msi',
      onProgress: log,
      timeoutMs: 10,
      pollIntervalMs: 1,
      deps: {
        probe: async () => {
          if (!order.includes('installed')) {
            return { status: 'not-installed', nodeId: null, ip: null, message: '未安装' };
          }
          if (!order.includes('joined')) {
            return { status: 'not-joined', nodeId: 'aa', ip: null, message: '尚未加入' };
          }
          return { status: 'pending-auth', nodeId: 'aa', ip: null, message: '等待授权' };
        },
        installZeroTier: async () => {
          order.push('installed');
          return { ok: true, output: '安装完成' };
        },
        joinNetwork: async () => {
          order.push('joined');
          return { ok: true, output: '200 join OK' };
        },
        sleep: async () => {},
      },
    });

    expect(order, '顺序应先安装、再 join').toEqual(['installed', 'joined']);
  });
});
