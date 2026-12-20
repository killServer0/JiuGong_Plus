/**
 * 九宫 Plus · ZeroTier 自动接入
 *
 * ## 目标
 *
 * 双击 exe 的人**不需要懂 ZeroTier**：
 *
 * ```
 * 检测安装 → 没装就静默装 → 自动 join 网络 → 轮询授权 → 授权后开浏览器
 * ```
 *
 * ## 一条无法自动化的步骤
 *
 * ZeroTier 的网络默认是 **PRIVATE**：新节点 join 后状态是 `ACCESS_DENIED`，
 * 必须由网络管理员在 my.zerotier.com 上勾选 Auth 才会变 `OK`。
 *
 * 这是 ZeroTier 的服务端设计，客户端绕不过去。所以本模块的做法是
 * **把等待明确化**：把节点 ID 打印出来、把网页链接打印出来，
 * 让房主一眼就知道该去哪儿点。
 *
 * ## 为什么不只用 CLI 查状态
 *
 * `zerotier-one_x64.exe -q listnetworks` 需要**管理员权限**
 * （要读 `authtoken.secret`）。每次查询都弹 UAC 是不可接受的。
 *
 * 但网络状态在 `C:\ProgramData\ZeroTier\One\networks.d\<nwid>.conf`
 * 里也有记录，**该目录普通用户可读**。所以：
 *
 *   - 状态查询 → 读文件（免提权、毫秒级）
 *   - join / 安装 → 必须提权（这两个是一次性动作）
 *
 * ## 文件说明
 *
 * 本文件是 .mjs（不是 .ts），因为要**内联进 exe 的入口 bundle**，
 * 由 esbuild 打包成 CJS。所以不写 TS 类型标注，用 JSDoc 代替。
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** ZeroTier 程序目录（安装后的固定位置） */
export const ZT_PROGRAM_DIR = 'C:\\Program Files (x86)\\ZeroTier\\One';

/** ZeroTier 数据目录 */
export const ZT_DATA_DIR = 'C:\\ProgramData\\ZeroTier\\One';

/** 可执行文件（主程序，`-q` 就是 CLI） */
export const ZT_EXE = join(ZT_DATA_DIR, 'zerotier-one_x64.exe');

/** 网络状态文件目录 */
export const ZT_NETWORKS_DIR = join(ZT_DATA_DIR, 'networks.d');

/** 本作的 ZeroTier 网络 ID */
export const DEFAULT_NETWORK_ID = '88c5b1f33947e0de';

/** 等待授权的默认间隔与上限 */
export const AUTH_POLL_INTERVAL_MS = 3_000;
export const AUTH_TIMEOUT_MS = 10 * 60_000;

/* ------------------------------------------------------------------ *
 * 安装检测
 * ------------------------------------------------------------------ */

/** @returns {boolean} ZeroTier 是否已安装 */
export function isInstalled() {
  return existsSync(ZT_EXE);
}

/**
 * 服务是否在运行。
 *
 * 用 `sc query` 而不是读注册表 —— 前者是公开稳定接口。
 *
 * @returns {Promise<boolean>}
 */
export async function isServiceRunning() {
  try {
    const { stdout } = await execFileAsync('sc.exe', ['query', 'ZeroTierOneService'], {
      windowsHide: true,
      timeout: 8_000,
    });
    return /RUNNING/i.test(stdout);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * 状态读取（免提权）
 * ------------------------------------------------------------------ */

/**
 * 本机节点 ID：从 identity.public 读（格式 `id:0:pubkey`）
 * @returns {string | null}
 */
export function readNodeId() {
  const p = join(ZT_DATA_DIR, 'identity.public');
  if (!existsSync(p)) return null;
  try {
    const raw = readFileSync(p, 'utf8').trim();
    const id = raw.split(':')[0] ?? '';
    return /^[0-9a-f]{10}$/i.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * 读网络状态文件，判断是否已加入且已授权。
 *
 * `.conf` 里的 `r=...0001` 表示「已授权」。未授权时该字段是别的值。
 *
 * ⚠️ 这是**内部格式**，ZeroTier 升级可能改。所以只做最保守判断，
 * 读不懂就当作「还没好」，宁可多等一轮。
 *
 * @param {string} networkId
 * @returns {{ joined: boolean, authorized: boolean }}
 */
export function readNetworkState(networkId) {
  const conf = join(ZT_NETWORKS_DIR, `${networkId}.conf`);
  if (!existsSync(conf)) return { joined: false, authorized: false };

  try {
    const text = readFileSync(conf, 'utf8');
    // r= 后面是十六进制，最低位 1 = 已授权
    const m = /^r=([0-9a-f]+)/m.exec(text);
    const authorized = m ? /1$/.test(m[1]) : false;
    return { joined: true, authorized };
  } catch {
    return { joined: true, authorized: false };
  }
}

/**
 * 已授权时，取 ZeroTier 分配的 IP。
 *
 * 直接问系统要（网卡上的地址），比解析 conf 可靠。
 *
 * @returns {Promise<string | null>}
 */
export async function readAssignedIp() {
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceAlias -like '*ZeroTier*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress",
      ],
      { windowsHide: true, timeout: 20_000 },
    );
    const ip = stdout.trim();
    return /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 探测
 * ------------------------------------------------------------------ */

/**
 * 一次性探测当前状态。
 *
 * @param {string} [networkId]
 * @returns {Promise<{ status: 'not-installed'|'service-stopped'|'not-joined'|'pending-auth'|'ready', nodeId: string|null, ip: string|null, message: string }>}
 */
export async function probe(networkId = DEFAULT_NETWORK_ID) {
  if (!isInstalled()) {
    return { status: 'not-installed', nodeId: null, ip: null, message: '未安装 ZeroTier' };
  }

  const nodeId = readNodeId();

  if (!(await isServiceRunning())) {
    return {
      status: 'service-stopped',
      nodeId,
      ip: null,
      message: 'ZeroTier 服务未运行',
    };
  }

  const net = readNetworkState(networkId);

  if (!net.joined) {
    return {
      status: 'not-joined',
      nodeId,
      ip: null,
      message: `尚未加入网络 ${networkId}`,
    };
  }

  if (!net.authorized) {
    return {
      status: 'pending-auth',
      nodeId,
      ip: null,
      message: `已申请加入网络 ${networkId}，等待房主授权`,
    };
  }

  const ip = await readAssignedIp();
  if (!ip) {
    return {
      status: 'pending-auth',
      nodeId,
      ip: null,
      message: '已授权，正在获取 IP…',
    };
  }

  return { status: 'ready', nodeId, ip, message: `已连上 ZeroTier：${ip}` };
}

/* ------------------------------------------------------------------ *
 * 动作（需要提权）
 * ------------------------------------------------------------------ */

/**
 * 以**管理员权限**跑一段 PowerShell，把输出取回来。
 *
 * ## 为什么必须提权
 *
 * `zerotier-one_x64.exe -q ...` 要读 `authtoken.secret`（管理员专属）。
 * 非提权时它报：
 *
 *     authtoken.secret not found or readable in C:\ProgramData\ZeroTier\One (try again as root)
 *
 * ⚠️ 曾经这里直接 `spawn('powershell.exe', ['-File', ps1])` —— 那是**普通权限**，
 *    参数名却叫 Elevated，实际根本没提权，导致 join 永远失败。
 *
 * ## 提权怎么做
 *
 * 之前试过 `Start-Process powershell -Verb RunAs -RedirectStandardOutput` ——
 * 那条路不通（RunAs 与重定向不能同时用）。
 *
 * 可用的是**两层脚本**：
 *   外层（普通权限）→ `Start-Process -Verb RunAs` 拉起内层
 *   内层（管理员）  → 干活，把输出写进临时文件
 *   外层            → 等内层结束，读那个文件
 *
 * ## 关于 UAC 弹窗
 *
 * 系统会弹一次「用户账户控制」，由用户点「是」。
 * 用户点「否」时 `Start-Process` 抛异常 —— 这里捕获后返回 null，
 * 由调用方区分「用户拒绝」与「执行失败」。
 *
 * @param {string} innerScript PowerShell 脚本内容（在管理员权限下执行）
 * @param {string} outFile     内层把输出写到这个文件
 * @returns {Promise<{ ok: boolean, output: string, cancelled?: boolean }>}
 */
async function runElevatedPowerShell(innerScript, outFile) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const inner = join(tmpdir(), `jiugong-zt-inner-${stamp}.ps1`);
  const outer = join(tmpdir(), `jiugong-zt-outer-${stamp}.ps1`);
  const errFile = join(tmpdir(), `jiugong-zt-err-${stamp}.txt`);

  writeFileSync(inner, innerScript, 'utf8');

  /*
   * 外层：提权启动内层，等它结束。
   *
   * `-Verb RunAs` 失败（用户点「否」）时抛异常 —— 捕获后写进 errFile，
   * 好让调用方知道是「被拒绝」而不是「执行出错」。
   */
  const outerScript = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${inner}' -Verb RunAs -Wait -WindowStyle Hidden`,
    '} catch {',
    `  "CANCELLED: $($_.Exception.Message)" | Out-File -FilePath '${errFile}' -Encoding utf8`,
    '}',
  ].join('\r\n');
  writeFileSync(outer, outerScript, 'utf8');

  try {
    await new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', outer],
        { windowsHide: true, stdio: 'ignore' },
      );
      child.on('exit', () => resolve());
      child.on('error', () => resolve());
    });

    const cancelled = existsSync(errFile);
    let output = '';
    if (existsSync(outFile)) {
      output = readFileSync(outFile, 'utf8');
    }

    // 清理临时文件
    for (const f of [inner, outer, outFile, errFile]) {
      rmSync(f, { force: true });
    }

    return { ok: !cancelled && output.length > 0, output: output.trim(), cancelled };
  } catch (e) {
    for (const f of [inner, outer, outFile, errFile]) {
      rmSync(f, { force: true });
    }
    return { ok: false, output: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 用管理员权限执行 ZeroTier CLI。
 *
 * @param {string[]} args
 * @returns {Promise<string>} CLI 原始输出（失败时为空串）
 */
export async function runCliElevated(args) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const outFile = join(tmpdir(), `jiugong-zt-cli-${stamp}.txt`);

  const argList = args.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(' ');
  const innerScript = [
    "$ErrorActionPreference = 'Continue'",
    'try {',
    `  & '${ZT_EXE}' -q ${argList} 2>&1 | Out-File -FilePath '${outFile}' -Encoding utf8`,
    '} catch {',
    `  "ERROR: $($_.Exception.Message)" | Out-File -FilePath '${outFile}' -Encoding utf8`,
    '}',
  ].join('\r\n');

  const r = await runElevatedPowerShell(innerScript, outFile);
  return r.output;
}

/**
 * 加入网络。
 *
 * 幂等：已在网络里时 ZeroTier 返回 `200 join OK`，不报错。
 *
 * @param {string} [networkId]
 * @returns {Promise<{ ok: boolean, output: string }>}
 */
export async function joinNetwork(networkId = DEFAULT_NETWORK_ID) {
  const out = await runCliElevated(['join', networkId]);
  return { ok: /200\s+join\s+OK/i.test(out), output: out.trim() };
}

/**
 * 静默安装 ZeroTier。
 *
 * @param {string} msiPath 内嵌解出来的 msi 路径
 * @returns {Promise<{ ok: boolean, output: string }>}
 */
export async function installZeroTier(msiPath) {
  if (!existsSync(msiPath)) {
    return { ok: false, output: `安装包不存在：${msiPath}` };
  }

  /*
   * ⚠️ 必须**提权**安装。
   *
   * 曾经这里直接 `spawn('msiexec.exe', ['/i', msiPath, '/qn', ...])` —— 普通权限。
   * 实测 msiexec 在非管理员下 /qn 安装返回 **1603**（致命错误），
   * 装不上任何东西。
   *
   * 现在走与 CLI 相同的提权通道：内层脚本里调 msiexec /i /qn，
   * 把退出码写到文件里，外层读回来判断。
   */
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const outFile = join(tmpdir(), `jiugong-zt-install-${stamp}.txt`);

  const innerScript = [
    "$ErrorActionPreference = 'Continue'",
    `$p = Start-Process -FilePath 'msiexec.exe' -ArgumentList '/i','${msiPath}','/qn','/norestart' -Wait -PassThru -WindowStyle Hidden`,
    `"EXITCODE=$($p.ExitCode)" | Out-File -FilePath '${outFile}' -Encoding utf8`,
  ].join('\r\n');

  const r = await runElevatedPowerShell(innerScript, outFile);

  if (r.cancelled) {
    return { ok: false, output: '用户取消了安装（UAC 被拒绝）' };
  }

  // 等安装完服务起来
  await new Promise((res) => setTimeout(res, 3_000));

  if (!isInstalled()) {
    const code = /EXITCODE=(\d+)/.exec(r.output)?.[1] ?? '未知';
    return { ok: false, output: `安装未生效（msiexec 退出码 ${code}）` };
  }

  return { ok: true, output: '安装完成' };
}

/* ------------------------------------------------------------------ *
 * 高层流程
 * ------------------------------------------------------------------ */

/**
 * 确保 ZeroTier 就绪：装好 + 加入网络 + 等到授权。
 *
 * @param {{
 *   networkId?: string,
 *   msiPath: string,
 *   onProgress: (line: string) => void,
 *   timeoutMs?: number
 * }} opts
 * @returns {Promise<string | null>} 就绪时返回分配的 IP
 */
export async function ensureZeroTier(opts) {
  const networkId = opts.networkId ?? DEFAULT_NETWORK_ID;
  const timeoutMs = opts.timeoutMs ?? AUTH_TIMEOUT_MS;
  const log = opts.onProgress;

  /*
   * 依赖注入。
   *
   * 五个分支里「未安装」「未授权」这两条在本机走不到
   * （本机已装且已授权），所以单测要能替换掉它们。
   *
   * 默认用真实实现；传了 deps 就用传的 —— 这样生产路径完全不变，
   * 同时状态机可以被完整测试。
   */
  const deps = opts.deps ?? {};
  const probeFn = deps.probe ?? probe;
  const installFn = deps.installZeroTier ?? installZeroTier;
  const joinFn = deps.joinNetwork ?? joinNetwork;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const pollInterval = opts.pollIntervalMs ?? AUTH_POLL_INTERVAL_MS;

  let state = await probeFn(networkId);

  /* ---------- 1. 没装 → 装 ---------- */
  if (state.status === 'not-installed') {
    log('未安装 ZeroTier，正在静默安装（会弹一次权限确认）…');
    const r = await installFn(opts.msiPath);
    if (!r.ok) {
      log(`安装失败：${r.output}`);
      return null;
    }
    log('ZeroTier 安装完成');
    state = await probeFn(networkId);
  }

  /* ---------- 2. 服务没跑 → 等一会儿 ---------- */
  if (state.status === 'service-stopped') {
    log('等待 ZeroTier 服务启动…');
    for (let i = 0; i < 10; i++) {
      await sleep(1_000);
      state = await probeFn(networkId);
      if (state.status !== 'service-stopped') break;
    }
    if (state.status === 'service-stopped') {
      log('ZeroTier 服务未能启动，请手动打开 ZeroTier 后重试');
      return null;
    }
  }

  /* ---------- 3. 没加入 → join ---------- */
  if (state.status === 'not-joined') {
    log(`正在申请加入网络 ${networkId}（会弹一次权限确认）…`);
    const j = await joinFn(networkId);
    if (!j.ok) {
      log(`加入失败：${j.output || '未知原因'}`);
      return null;
    }
    log('已提交加入申请');
    state = await probeFn(networkId);
  }

  /* ---------- 4. 等授权 ---------- */
  if (state.status === 'pending-auth') {
    const nodeId = state.nodeId ?? '(未知)';
    log('');
    log('  ┌────────────────────────────────────────────────┐');
    log('  │  需要房主授权                                  │');
    log('  └────────────────────────────────────────────────┘');
    log('');
    log(`  你的节点 ID：${nodeId}`);
    log(`  网络 ID：    ${networkId}`);
    log('');
    log('  把上面两行发给房主，让他打开这个页面勾选 Auth：');
    log(`  https://my.zerotier.com/network/${networkId}`);
    log('');
    log('  授权通过后会自动继续，不用做别的。');

    const deadline = Date.now() + timeoutMs;
    let lastMsg = '';
    while (Date.now() < deadline) {
      await sleep(pollInterval);
      const s = await probeFn(networkId);
      if (s.status === 'ready' && s.ip) {
        log('');
        log(`  授权通过！已连上 ZeroTier：${s.ip}`);
        return s.ip;
      }
      if (s.message !== lastMsg) {
        lastMsg = s.message;
        log(`  … ${s.message}`);
      }
    }

    log('等待授权超时（10 分钟）。请房主授权后重新打开本程序。');
    return null;
  }

  /* ---------- 5. 已就绪 ---------- */
  if (state.status === 'ready' && state.ip) {
    log(`已连上 ZeroTier：${state.ip}`);
    return state.ip;
  }

  log(`ZeroTier 状态异常：${state.message}`);
  return null;
}

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

/**
 * networks.d 里的所有网络 ID（调试用）
 * @returns {string[]}
 */
export function listJoinedNetworks() {
  if (!existsSync(ZT_NETWORKS_DIR)) return [];
  try {
    return readdirSync(ZT_NETWORKS_DIR)
      .filter((f) => f.endsWith('.conf') && !f.endsWith('.local.conf'))
      .map((f) => f.replace(/\.conf$/, ''));
  } catch {
    return [];
  }
}
