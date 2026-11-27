import { test, type Page } from '@playwright/test';

/**
 * Failure diagnostics for the release gate. These records are deliberately
 * kept apart from the console-error list: the console assertion still fails
 * on every error-typed console message, and these observations only explain
 * why it failed.
 */
export interface GlDiagnosticEvent {
  kind: 'contextlost' | 'contextrestored' | 'warning' | 'log' | 'pageerror';
  at: number;
  text?: string;
  url?: string;
  statusMessage?: string;
}

export interface WebglDiagnostics {
  events: GlDiagnosticEvent[];
  final: Record<string, unknown> | null;
}

const MAX_EVENTS = 60;

const RELEVANT = /context\s*(lost|restored)|context_lost_webgl|webglrenderer:\s*context|webglprogram:|shader\s+error|gpu\s+process|swiftshader/i;

function push(diagnostics: WebglDiagnostics, event: GlDiagnosticEvent): void {
  if (diagnostics.events.length < MAX_EVENTS) diagnostics.events.push(event);
}

/**
 * Install observation before the first navigation so the first-frame context
 * and shader activity is captured. `page.exposeFunction` survives reloads.
 */
export async function installWebglDiagnostics(
  page: Page,
  diagnostics: WebglDiagnostics
): Promise<void> {
  await page.exposeFunction('__roamGlDiag', (payload: GlDiagnosticEvent) => {
    push(diagnostics, payload);
  });

  await page.addInitScript(() => {
    const emit = (payload: Record<string, unknown>): void => {
      try {
        (window as unknown as {
          __roamGlDiag?: (payload: Record<string, unknown>) => void;
        }).__roamGlDiag?.(payload);
      } catch {
        /* diagnostics must never alter gameplay */
      }
    };

    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof originalGetContext>
    ): ReturnType<typeof originalGetContext> {
      const context = originalGetContext.apply(this, args);
      const type = String(args[0] ?? '');
      if (context && /webgl/i.test(type)) {
        const canvas = this as HTMLCanvasElement & { __roamGlDiagHooked?: boolean };
        if (!canvas.__roamGlDiagHooked) {
          canvas.__roamGlDiagHooked = true;
          canvas.addEventListener('webglcontextlost', (event) => {
            emit({
              kind: 'contextlost',
              at: performance.now(),
              statusMessage: (event as WebGLContextEvent).statusMessage || '',
              url: location.href
            });
          }, false);
          canvas.addEventListener('webglcontextrestored', () => {
            emit({ kind: 'contextrestored', at: performance.now(), url: location.href });
          }, false);
        }
      }
      return context;
    } as typeof originalGetContext;

    const relevant = /context\s*(lost|restored)|context_lost_webgl|webglrenderer:\s*context|webglprogram:|shader\s+error|gpu\s+process/i;
    for (const level of ['log', 'warn'] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]): void => {
        let text = '';
        try {
          text = args.map((value) => (typeof value === 'string' ? value : String(value))).join(' ');
        } catch {
          text = '<unprintable>';
        }
        if (relevant.test(text)) emit({ kind: level === 'log' ? 'log' : 'warning', at: performance.now(), text: text.slice(0, 600) });
        original(...args);
      };
    }
  });

  page.on('console', (message) => {
    const type = message.type();
    if (type === 'error') return; // already owned by the release gate collector
    const text = message.text();
    if (RELEVANT.test(text)) {
      push(diagnostics, { kind: 'warning', at: Date.now(), text: text.slice(0, 600) });
    }
  });
  page.on('pageerror', (error) => {
    push(diagnostics, { kind: 'pageerror', at: Date.now(), text: error.message.slice(0, 600) });
  });
}

export async function snapshotWebgl(
  page: Page
): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const game = (window as unknown as {
      __roam?: {
        game?: {
          running?: boolean;
          activePauseReasons?: readonly string[];
          graphicsRecoveryVisible?: boolean;
          renderer?: {
            getContext?: () => WebGL2RenderingContext | WebGLRenderingContext | null;
            info?: { programs?: unknown[]; render?: { calls?: number } };
          };
        };
      };
    }).__roam?.game;
    const gl = game?.renderer?.getContext?.() ?? null;
    const debugInfo = gl?.getExtension?.('WEBGL_debug_renderer_info') ?? null;
    const parameter = (name: string): unknown => {
      try {
        return gl ? gl.getParameter((gl as unknown as Record<string, number>)[name]) : null;
      } catch {
        return null;
      }
    };
    return {
      url: location.href,
      userAgent: navigator.userAgent,
      gameRunning: Boolean(game?.running),
      activePauseReasons: game?.activePauseReasons ?? [],
      graphicsRecoveryVisible: Boolean(game?.graphicsRecoveryVisible),
      rendererPrograms: game?.renderer?.info?.programs?.length ?? null,
      renderCalls: game?.renderer?.info?.render?.calls ?? null,
      gl: gl
        ? {
            version: parameter('VERSION'),
            shadingLanguageVersion: parameter('SHADING_LANGUAGE_VERSION'),
            unmaskedRenderer: debugInfo
              ? gl.getParameter((debugInfo as unknown as Record<string, number>).UNMASKED_RENDERER_WEBGL)
              : null,
            isContextLost: gl.isContextLost(),
            error: gl.getError()
          }
        : null
    };
  });
}

/** Attach the diagnostic report without touching the console-error list. */
export async function attachWebglDiagnostics(
  page: Page,
  diagnostics: WebglDiagnostics,
  errors: readonly string[]
): Promise<void> {
  let final: Record<string, unknown> | null = null;
  try {
    final = await snapshotWebgl(page);
  } catch (error) {
    final = { snapshotError: error instanceof Error ? error.message : String(error) };
  }
  diagnostics.final = final;
  const report = {
    firstConsoleError: errors[0] ?? null,
    firstShaderError: errors.find((entry) => /WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(entry)) ?? null,
    events: diagnostics.events,
    final
  };
  await test.info().attach('webgl-diagnostics', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json'
  });
}
