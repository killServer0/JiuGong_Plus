import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';

/**
 * ZeroTier 接入模块测试
 *
 * ## 这个文件能测什么、不能测什么
 *
 * `scripts/zerotier.mjs` 的大部分行为依赖**本机真实的 ZeroTier 安装**
 * （服务状态、网络授权、IP 分配）。那些不能造假，也不该在 CI 里跑。
 *
 * 所以这里只测**纯逻辑**与**真实环境下的探测结果是否自洽**：
 *
 *   - 常量路径格式正确
 *   - `probe()` 返回的结构合法（status 是枚举之一）
 *   - 若本机已授权，`probe()` 应给出 IP 且格式正确
 *   - 若本机未装，`probe()` 应返回 not-installed
 *
 * 这样测试在任何机器上都能跑，且对「读文件解析状态」这条核心逻辑有覆盖。
 */

interface ZtModule {
  isInstalled: () => boolean;
  readNodeId: () => string | null;
  isServiceRunning: () => Promise<boolean>;
  readNetworkState: (id: string) => { joined: boolean; authorized: boolean };
  readAssignedIp: () => Promise<string | null>;
  probe: (id?: string) => Promise<{
    status: string;
    nodeId: string | null;
    ip: string | null;
    message: string;
  }>;
  listJoinedNetworks: () => string[];
  ZT_EXE: string;
  ZT_DATA_DIR: string;
  ZT_NETWORKS_DIR: string;
  DEFAULT_NETWORK_ID: string;
  AUTH_POLL_INTERVAL_MS: number;
  AUTH_TIMEOUT_MS: number;
}

/**
 * 动态导入 .mjs。
 *
 * `scripts/zerotier.mjs` 不在 tsconfig 的 include 里（它是给 exe 内联用的），
 * 所以用**变量路径**导入 —— 绕开 TS 的模块解析，运行时由 vitest 正常加载。
 *
 * 加类型断言把结果收成 `ZtModule`，测试内部就有类型提示了。
 */
const ZT_MODULE_PATH = '../../scripts/zerotier.mjs';

async function load(): Promise<ZtModule> {
  const mod = (await import(/* @vite-ignore */ ZT_MODULE_PATH)) as unknown;
  return mod as ZtModule;
}

const VALID_STATUS = new Set([
  'not-installed',
  'service-stopped',
  'not-joined',
  'pending-auth',
  'ready',
]);

describe('常量', () => {
  it('路径指向 ZeroTier 的标准安装位置', async () => {
    const zt = await load();
    expect(zt.ZT_DATA_DIR).toContain('ProgramData');
    expect(zt.ZT_DATA_DIR).toContain('ZeroTier');
    expect(zt.ZT_EXE).toContain('zerotier-one_x64.exe');
    expect(zt.ZT_NETWORKS_DIR).toContain('networks.d');
  });

  it('网络 ID 是 16 位十六进制', async () => {
    const zt = await load();
    expect(zt.DEFAULT_NETWORK_ID).toMatch(/^[0-9a-f]{16}$/);
  });

  it('300 秒级别的轮询参数合理', async () => {
    const zt = await load();
    // 3 秒一轮、10 分钟超时 —— 轮数不该超过 1000，否则日志会爆
    expect(zt.AUTH_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(1_000);
    expect(zt.AUTH_TIMEOUT_MS / zt.AUTH_POLL_INTERVAL_MS).toBeLessThan(1_000);
  });
});

describe('节点 ID 读取', () => {
  it('已安装时能读出 10 位十六进制 ID', async () => {
    const zt = await load();
    if (!zt.isInstalled()) {
      // 本机没装 ZeroTier —— 这个测试跳过（不算失败）
      expect(zt.readNodeId()).toBeNull();
      return;
    }
    const id = zt.readNodeId();
    expect(id, '已安装时应能读出节点 ID').not.toBeNull();
    expect(id).toMatch(/^[0-9a-f]{10}$/);
  });
});

describe('网络状态文件解析', () => {
  it('不存在的网络返回未加入', async () => {
    const zt = await load();
    const r = zt.readNetworkState('0000000000000000');
    expect(r.joined).toBe(false);
    expect(r.authorized).toBe(false);
  });

  it('本机网络的状态与实际一致', async () => {
    const zt = await load();
    if (!zt.isInstalled()) return;

    const joined = zt.listJoinedNetworks();
    // 若已加入本作的网络，状态文件应说 joined=true
    if (joined.includes(zt.DEFAULT_NETWORK_ID)) {
      const r = zt.readNetworkState(zt.DEFAULT_NETWORK_ID);
      expect(r.joined, '列在 networks.d 里就该是 joined').toBe(true);
      console.log(
        `   本机网络 ${zt.DEFAULT_NETWORK_ID}: joined=${r.joined} authorized=${r.authorized}`,
      );
    }
  });
});

describe('probe 返回值', () => {
  it('status 始终是合法枚举', async () => {
    const zt = await load();
    const p = await zt.probe();
    expect(VALID_STATUS.has(p.status), `未知状态：${p.status}`).toBe(true);
    expect(p.message, '应有说明文案').toBeTruthy();
  });

  it('ready 时必须给出合法 IPv4', async () => {
    const zt = await load();
    const p = await zt.probe();
    if (p.status !== 'ready') return;

    expect(p.ip, 'ready 时应有 IP').not.toBeNull();
    expect(p.ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

    // 不该是回环或链路本地
    expect(p.ip).not.toMatch(/^127\./);
    expect(p.ip).not.toMatch(/^169\.254\./);
  });

  it('非 ready 时 ip 为 null', async () => {
    const zt = await load();
    const p = await zt.probe();
    if (p.status === 'ready') return;
    expect(p.ip, `${p.status} 状态不该有 IP`).toBeNull();
  });

  it('not-installed 时不报节点 ID', async () => {
    const zt = await load();
    const p = await zt.probe();
    if (p.status !== 'not-installed') return;
    expect(p.nodeId).toBeNull();
  });
});

describe('真实环境自洽性', () => {
  it('已安装 → 数据目录存在', async () => {
    const zt = await load();
    if (!zt.isInstalled()) return;
    expect(existsSync(zt.ZT_DATA_DIR), '装了就应有数据目录').toBe(true);
  });

  it('服务状态与 probe 结果一致', async () => {
    const zt = await load();
    if (!zt.isInstalled()) return;

    const running = await zt.isServiceRunning();
    const p = await zt.probe();

    if (!running) {
      expect(p.status, '服务没跑时不该是 ready').not.toBe('ready');
    } else {
      expect(p.status, '服务在跑时不该是 service-stopped').not.toBe('service-stopped');
    }
  });
});
