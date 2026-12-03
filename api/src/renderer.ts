/**
 * Thumbnail renderer (spec §9.3, ADR 0004 D3).
 *
 * The API image must never carry Chromium, so Playwright is imported
 * *dynamically*, and only after `THUMBNAILS=on` has been checked. Tests inject a
 * loader and assert it is untouched when thumbnails are off.
 */

export interface Renderer {
  render(html: string): Promise<Buffer>;
}

/** §9.3: render at 1200×900, deviceScaleFactor 1. */
export const THUMBNAIL_VIEWPORT = { width: 1200, height: 900 } as const;
export const THUMBNAIL_DEVICE_SCALE_FACTOR = 1;
/** §9.3: a render that takes longer than this is a failure, not a hang. */
export const RENDER_TIMEOUT_MS = 15_000;
/** §9.2: thumbnail output ≤ 200 KB. Quality is dialed down to fit. */
export const THUMBNAIL_MAX_BYTES = 200 * 1024;
export const WEBP_QUALITY_STEPS = [80, 60, 40, 20] as const;

type PlaywrightModule = typeof import('playwright');
export type PlaywrightLoader = () => Promise<PlaywrightModule>;

export interface RendererOptions {
  /** Injectable for tests; production uses the dynamic import below. */
  loadPlaywright?: PlaywrightLoader;
  timeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Headless-Chromium renderer. Every network request from the page is aborted
 * (§8.3 / §9.3: the renderer must not fetch anything), scripts are disabled,
 * and the page is offline — the HTML is expected to be self-contained.
 *
 * Encoding: Playwright's screenshot API only exposes PNG/JPEG, so the WebP
 * bytes come from Chromium's own `Page.captureScreenshot` CDP command, which
 * supports `format: 'webp'` with a quality parameter. No extra encoder
 * dependency is added to the worker.
 */
export class PlaywrightRenderer implements Renderer {
  private readonly loadPlaywright: PlaywrightLoader;
  private readonly timeoutMs: number;

  constructor(options: RendererOptions = {}) {
    this.loadPlaywright = options.loadPlaywright ?? (() => import('playwright'));
    this.timeoutMs = options.timeoutMs ?? RENDER_TIMEOUT_MS;
  }

  async render(html: string): Promise<Buffer> {
    const { chromium } = await this.loadPlaywright();
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({
        viewport: { ...THUMBNAIL_VIEWPORT },
        deviceScaleFactor: THUMBNAIL_DEVICE_SCALE_FACTOR,
        javaScriptEnabled: false,
        offline: true,
      });

      // §8.3/§9.3: no outbound request from the page context, ever.
      await context.route('**/*', (route) => route.abort());

      const page = await context.newPage();
      page.setDefaultTimeout(this.timeoutMs);
      await page.setContent(html, { waitUntil: 'load', timeout: this.timeoutMs });

      const session = await context.newCDPSession(page);
      let screenshot: Buffer | null = null;
      for (const quality of WEBP_QUALITY_STEPS) {
        const result = await withTimeout(
          session.send('Page.captureScreenshot', {
            format: 'webp',
            quality,
            captureBeyondViewport: false,
          }),
          this.timeoutMs,
          'Page.captureScreenshot',
        );
        screenshot = Buffer.from(result.data, 'base64');
        if (screenshot.byteLength <= THUMBNAIL_MAX_BYTES) break;
      }

      if (!screenshot || screenshot.byteLength === 0) {
        throw new Error('Thumbnail render produced no bytes.');
      }
      if (screenshot.byteLength > THUMBNAIL_MAX_BYTES) {
        throw new Error(
          `Thumbnail is ${screenshot.byteLength} bytes after quality reduction; cap is ${THUMBNAIL_MAX_BYTES}.`,
        );
      }
      return screenshot;
    } finally {
      await browser.close();
    }
  }
}

/**
 * The `THUMBNAILS` gate. Returns `null` when thumbnails are off — in that case
 * the worker does not start and Playwright is never imported.
 */
export function createRenderer(
  config: { thumbnails: 'on' | 'off' },
  options: RendererOptions = {},
): Renderer | null {
  if (config.thumbnails !== 'on') return null;
  return new PlaywrightRenderer(options);
}
