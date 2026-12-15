/**
 * 九宫 Plus · 服务器配置
 *
 * 优先级（从高到低）：
 *   1. 命令行参数（--port=5181）
 *   2. 环境变量（PORT / MAX_SPECTATORS / ...）
 *   3. 配置文件（jiugong.config.json，默认在 cwd）
 *   4. 代码默认值
 *
 * 为什么不用依赖库：配置项只有几个，手写解析比引入 dotenv + yargs 更可控，
 * 也符合本仓库「server 只依赖 ws」的约定。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RoomStore } from './store.js';
import { FileRoomStore } from './store.js';
import { DEFAULT_MAX_SPECTATORS } from './server.js';
import { DEFAULT_MAX_ARCHIVED } from './store.js';

/** 服务器配置 */
export interface ServerConfig {
  /** 监听端口 */
  readonly port: number;
  /** 单房间观战者上限（0 = 不限） */
  readonly maxSpectators: number;
  /** 归档保留场数（0 = 不限） */
  readonly maxArchived: number;
  /** 持久化目录；null 表示不持久化 */
  readonly dataDir: string | null;
  /** 是否信任反向代理的 X-Forwarded-For */
  readonly trustProxy: boolean;
  /** 配置文件路径（用于日志） */
  readonly source: 'args' | 'env' | 'file' | 'default';
}

/** 代码默认值 */
export const DEFAULT_CONFIG: ServerConfig = {
  port: 5181,
  maxSpectators: DEFAULT_MAX_SPECTATORS,
  maxArchived: DEFAULT_MAX_ARCHIVED,
  dataDir: './jiugong-data',
  trustProxy: false,
  source: 'default',
};

/** 解析结果 —— 成功或带原因的失败 */
export type ConfigResult =
  | { readonly ok: true; readonly config: ServerConfig }
  | { readonly ok: false; readonly reason: string };

/** 把字符串解析成非负整数；非法返回 undefined */
function parseNonNegativeInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  // 只接受纯十进制数字（拒绝 "12px"、"1e3" 这类）
  if (!/^\d+$/.test(trimmed)) return undefined;
  const v = Number(trimmed);
  return Number.isSafeInteger(v) && v >= 0 ? v : undefined;
}

/**
 * 解析配置。
 *
 * @param argv   命令行参数（不含 node 与脚本路径）
 * @param env    环境变量
 * @param readFile 读文件（便于测试注入）
 */
export function loadConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
  readFile: (path: string) => string | null = defaultReadFile,
): ConfigResult {
  const errors: string[] = [];

  /* ---- 1. 配置文件（最低优先级，先读）---- */
  const configPath = pickArgValue(argv, 'config') ?? env['JIUQONG_CONFIG'] ?? null;
  const fileConfig = configPath ? readConfigFile(configPath, readFile) : null;

  // 布尔型：--trustProxy / TRUST_PROXY / 配置文件
  const boolValue = (argName: string, envName: string, fileValue: unknown, fallback: boolean): boolean => {
    const a = pickArgValue(argv, argName);
    // 标志存在即为真（--trustProxy 不带值时 pickArgValue 返回空串）；
    // 只有显式写 =false / =0 才算关闭
    if (a !== null) return a !== 'false' && a !== '0';
    const e = env[envName];
    if (e !== undefined && e !== '') return e !== 'false' && e !== '0';
    if (typeof fileValue === 'boolean') return fileValue;
    if (typeof fileValue === 'string') return fileValue !== 'false' && fileValue !== '0';
    return fallback;
  };

  /* ---- 2. 环境变量 ---- */
  /* ---- 3. 命令行参数 ---- */

  // 端口
  const portResult = resolveNumber({
    argName: 'port',
    envName: 'PORT',
    fileValue: fileConfig?.['port'],
    argv,
    env,
    fallback: DEFAULT_CONFIG.port,
    allowZero: true, // 0 = 随机分配（测试用）
    label: '端口',
  });
  if (!portResult.ok) errors.push(portResult.reason);

  // 观战者上限
  const specResult = resolveNumber({
    argName: 'maxSpectators',
    envName: 'MAX_SPECTATORS',
    fileValue: fileConfig?.['maxSpectators'],
    argv,
    env,
    fallback: DEFAULT_CONFIG.maxSpectators,
    allowZero: true,
    label: '观战者上限',
  });
  if (!specResult.ok) errors.push(specResult.reason);

  // 归档保留场数
  const archResult = resolveNumber({
    argName: 'maxArchived',
    envName: 'MAX_ARCHIVED',
    fileValue: fileConfig?.['maxArchived'],
    argv,
    env,
    fallback: DEFAULT_CONFIG.maxArchived,
    allowZero: true,
    label: '归档保留场数',
  });
  if (!archResult.ok) errors.push(archResult.reason);

  // 数据目录（空字符串 = 关闭持久化）
  const dataDirArg = pickArgValue(argv, 'dataDir');
  const dataDirEnv = env['DATA_DIR'];
  const dataDirFile = fileConfig?.['dataDir'];
  let dataDir: string | null = DEFAULT_CONFIG.dataDir;

  if (dataDirArg !== null) {
    dataDir = dataDirArg === '' || dataDirArg === 'off' ? null : dataDirArg;
  } else if (dataDirEnv !== undefined) {
    dataDir = dataDirEnv === '' || dataDirEnv === 'off' ? null : dataDirEnv;
  } else if (typeof dataDirFile === 'string') {
    dataDir = dataDirFile === '' || dataDirFile === 'off' ? null : dataDirFile;
  }

  if (errors.length > 0) {
    return { ok: false, reason: errors.join('；') };
  }

  // 走到这里三个解析都成功（有失败的话上面已经返回）
  if (!portResult.ok || !specResult.ok || !archResult.ok) {
    return { ok: false, reason: '配置解析异常' };
  }

  // 判断配置来源（用于启动日志）
  const source: ServerConfig['source'] =
    argv.some((a) => a.startsWith('--')) ? 'args'
    : Object.keys(env).some((k) =>
          ['PORT', 'MAX_SPECTATORS', 'MAX_ARCHIVED', 'DATA_DIR', 'TRUST_PROXY'].includes(k),
        )
      ? 'env'
      : fileConfig
        ? 'file'
        : 'default';

  return {
    ok: true,
    config: {
      port: portResult.value,
      maxSpectators: specResult.value,
      maxArchived: archResult.value,
      dataDir,
      trustProxy: boolValue('trustProxy', 'TRUST_PROXY', fileConfig?.['trustProxy'], DEFAULT_CONFIG.trustProxy),
      source,
    },
  };
}

/** 从 `--key=value` 或 `--key value` 中取值 */
export function pickArgValue(argv: readonly string[], key: string): string | null {
  const prefix = `--${key}=`;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith(prefix)) return a.slice(prefix.length);
    if (a === `--${key}`) {
      const next = argv[i + 1];
      // 下一个不是另一个选项时才算值
      if (next !== undefined && !next.startsWith('--')) return next;
      return '';
    }
  }
  return null;
}

/** 数字型配置的解析结果 */
type NumberResult = { ok: true; value: number } | { ok: false; reason: string };

/** 按优先级解析一个数字配置项 */
function resolveNumber(opts: {
  argName: string;
  envName: string;
  fileValue: unknown;
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  fallback: number;
  allowZero: boolean;
  label: string;
}): NumberResult {
  const { argName, envName, fileValue, argv, env, fallback, label } = opts;

  // 命令行
  const argRaw = pickArgValue(argv, argName);
  if (argRaw !== null) {
    const v = parseNonNegativeInt(argRaw);
    if (v === undefined) {
      return { ok: false, reason: `${label}（--${argName}）不是合法的非负整数：${argRaw}` };
    }
    return { ok: true, value: v };
  }

  // 环境变量
  const envRaw = env[envName];
  if (envRaw !== undefined && envRaw !== '') {
    const v = parseNonNegativeInt(envRaw);
    if (v === undefined) {
      return { ok: false, reason: `${label}（${envName}）不是合法的非负整数：${envRaw}` };
    }
    return { ok: true, value: v };
  }

  // 配置文件
  if (typeof fileValue === 'number') {
    if (!Number.isSafeInteger(fileValue) || fileValue < 0) {
      return { ok: false, reason: `${label}（配置文件）不是合法的非负整数：${String(fileValue)}` };
    }
    return { ok: true, value: fileValue };
  }
  if (typeof fileValue === 'string') {
    const v = parseNonNegativeInt(fileValue);
    if (v === undefined) {
      return { ok: false, reason: `${label}（配置文件）不是合法的非负整数：${fileValue}` };
    }
    return { ok: true, value: v };
  }

  return { ok: true, value: fallback };
}

/** 读取配置文件；不存在或坏掉都返回 null（配置是可选增强） */
function readConfigFile(
  path: string,
  readFile: (p: string) => string | null,
): Record<string, unknown> | null {
  const raw = readFile(path);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 默认文件读取（同步、失败返回 null） */
function defaultReadFile(path: string): string | null {
  try {
    return readFileSync(resolve(path), 'utf8');
  } catch {
    return null;
  }
}

/**
 * 按配置创建存储。
 *
 * `dataDir` 为 null 时返回 null（不持久化）。
 */
export function createStore(config: ServerConfig): RoomStore | null {
  if (config.dataDir === null) return null;
  return new FileRoomStore(config.dataDir);
}

/** 把配置渲染成启动日志 */
export function describeConfig(config: ServerConfig): string[] {
  return [
    `端口         : ${config.port}${config.port === 0 ? '（随机分配）' : ''}`,
    `观战者上限   : ${config.maxSpectators === 0 ? '不限' : `${config.maxSpectators} 人`}`,
    `归档保留     : ${config.maxArchived === 0 ? '不限' : `${config.maxArchived} 场`}`,
    `数据目录     : ${config.dataDir ?? '（不持久化）'}`,
    `信任反代头   : ${config.trustProxy ? '是（读 X-Forwarded-For）' : '否（直连模式）'}`,
    `配置来源     : ${config.source}`,
  ];
}
