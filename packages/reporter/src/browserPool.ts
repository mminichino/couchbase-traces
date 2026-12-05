import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
} from 'playwright-core';

import { browserRecyclesCounter } from './metrics';

export const CHROMIUM_SANDBOXED_ARGS = [
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-extensions',
  '--disable-sync',
  '--font-render-hinting=none',
  '--mute-audio',
  '--no-first-run',
] as const;

export function buildChromiumLaunchArgs(extraArgs: string[] = []): string[] {
  const combined = [...CHROMIUM_SANDBOXED_ARGS, ...extraArgs];
  for (const arg of combined) {
    const normalized = arg.trim().toLowerCase();
    if (
      normalized === '--no-sandbox' ||
      normalized === '--disable-setuid-sandbox'
    ) {
      throw new Error(
        `Refusing to launch Chromium with sandbox-disabling flag: ${arg}`,
      );
    }
  }
  return combined;
}

type BrowserGeneration = {
  browser: Browser;
  activeContexts: number;
  completedRenders: number;
  retiring: boolean;
};

/**
 * Manages a sandboxed headless Chromium process, creating an isolated
 * ephemeral BrowserContext per render job and recycling the Chromium process
 * cleanly every `recycleAfterRenders` renders once active contexts close.
 */
export class SandboxedBrowserPool {
  private current: BrowserGeneration | null = null;
  private launching: Promise<BrowserGeneration> | null = null;
  private closed = false;
  private totalRenders = 0;

  constructor(
    private readonly opts: {
      recycleAfterRenders: number;
      executablePath?: string;
    },
  ) {}

  get rendersCompleted(): number {
    return this.totalRenders;
  }

  private async ensureGeneration(): Promise<BrowserGeneration> {
    if (this.closed) {
      throw new Error('Browser pool is closed');
    }
    if (
      this.current &&
      !this.current.retiring &&
      this.current.browser.isConnected()
    ) {
      return this.current;
    }
    if (this.launching) {
      return this.launching;
    }

    this.launching = (async () => {
      const args = buildChromiumLaunchArgs();
      const browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        args,
        ...(this.opts.executablePath
          ? { executablePath: this.opts.executablePath }
          : {}),
      });
      const gen: BrowserGeneration = {
        browser,
        activeContexts: 0,
        completedRenders: 0,
        retiring: false,
      };
      this.current = gen;
      return gen;
    })().finally(() => {
      this.launching = null;
    });

    return this.launching;
  }

  async withEphemeralContext<T>(
    contextOptions: BrowserContextOptions,
    fn: (context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    const gen = await this.ensureGeneration();
    gen.activeContexts += 1;
    const context = await gen.browser.newContext({
      acceptDownloads: false,
      bypassCSP: false,
      serviceWorkers: 'block',
      ...contextOptions,
    });

    try {
      return await fn(context);
    } finally {
      await context.close().catch(() => undefined);
      gen.activeContexts -= 1;
      gen.completedRenders += 1;
      this.totalRenders += 1;

      if (
        gen.completedRenders >= this.opts.recycleAfterRenders &&
        !gen.retiring
      ) {
        gen.retiring = true;
        if (this.current === gen) {
          this.current = null;
        }
      }
      if (gen.retiring && gen.activeContexts <= 0) {
        browserRecyclesCounter.add(1);
        await gen.browser.close().catch(() => undefined);
      }
    }
  }

  async verifyReady(): Promise<boolean> {
    if (this.closed) return false;
    try {
      const gen = await this.ensureGeneration();
      return gen.browser.isConnected();
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const gen = this.current;
    this.current = null;
    if (gen) {
      gen.retiring = true;
      await gen.browser.close().catch(() => undefined);
    }
  }
}
