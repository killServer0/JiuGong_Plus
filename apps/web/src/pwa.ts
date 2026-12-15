/**
 * 九宫 Plus · PWA 支持
 *
 * 三件事：
 *   1. 注册 Service Worker（离线可用）
 *   2. 捕获 `beforeinstallprompt`，给用户一个「安装到桌面」按钮
 *   3. 在 iOS 上 Safari 不支持该事件 → 显示手动添加的说明
 *
 * ⚠️ 只在**生产构建**注册 SW。
 * 开发时（vite dev）注册会导致改代码后浏览器一直跑旧缓存，
 * 排查起来极其痛苦。
 */

/** 安装提示事件（浏览器专有，未在标准 lib.dom 里） */
interface BeforeInstallPromptEvent extends Event {
  readonly platforms: readonly string[];
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** 是否 iOS（Safari 不支持 beforeinstallprompt） */
function isIos(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 13+ 的 UA 伪装成 Mac，用 touch 点数辅助判断
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Mac') && navigator.maxTouchPoints > 1);
}

/** 是否已经在独立窗口里跑（说明已安装） */
function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/** 注册 Service Worker */
async function registerServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;

  // 开发模式不注册 —— 否则热更新会被旧缓存挡住
  if (import.meta.env.DEV) return;

  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });

    // 有新版本在等待时，提示用户刷新（不做强制刷新，避免打断对局）
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      if (!sw) return;
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdateHint();
        }
      });
    });
  } catch {
    // 注册失败不影响游戏本身
  }
}

/** 底部提示条 */
function showHint(text: string, action?: { label: string; onClick: () => void }): void {
  document.querySelector('.jg-pwa-hint')?.remove();

  const bar = document.createElement('div');
  bar.className = 'jg-pwa-hint';
  bar.setAttribute('data-testid', 'pwa-hint');

  const span = document.createElement('span');
  span.textContent = text;
  bar.append(span);

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'jg-pwa-hint-btn';
    btn.textContent = action.label;
    btn.setAttribute('data-testid', 'pwa-hint-action');
    btn.addEventListener('click', () => {
      action.onClick();
      bar.remove();
    });
    bar.append(btn);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'jg-pwa-hint-close';
  close.textContent = '×';
  close.setAttribute('aria-label', '关闭');
  close.addEventListener('click', () => bar.remove());
  bar.append(close);

  document.body.append(bar);
}

/** 有新版本可用 */
function showUpdateHint(): void {
  showHint('有新版本', {
    label: '重启',
    onClick: () => window.location.reload(),
  });
}

/**
 * 初始化 PWA 交互。
 *
 * @returns 供测试读取的状态
 */
export function initPwa(): { canInstall: () => boolean; promptInstall: () => Promise<boolean> } {
  void registerServiceWorker();

  let deferred: BeforeInstallPromptEvent | null = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    // 阻止浏览器默认的迷你信息条，用我们自己的按钮
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;

    showHint('可以安装到桌面，像 App 一样打开', {
      label: '安装',
      onClick: () => {
        void promptInstall();
      },
    });
  });

  const promptInstall = async (): Promise<boolean> => {
    if (!deferred) return false;
    const evt = deferred;
    deferred = null;
    await evt.prompt();
    const choice = await evt.userChoice;
    return choice.outcome === 'accepted';
  };

  // 已安装则不再提示
  window.addEventListener('appinstalled', () => {
    deferred = null;
    document.querySelector('.jg-pwa-hint')?.remove();
  });

  /*
   * iOS：Safari 不支持 beforeinstallprompt，
   * 只能告诉用户手动「分享 → 添加到主屏幕」。
   * 延迟几秒再提示，避免一进页面就弹。
   */
  if (isIos() && !isStandalone()) {
    window.setTimeout(() => {
      showHint('iOS 上点「分享」→「添加到主屏幕」可像 App 一样使用');
    }, 4000);
  }

  return {
    canInstall: () => deferred !== null,
    promptInstall,
  };
}
