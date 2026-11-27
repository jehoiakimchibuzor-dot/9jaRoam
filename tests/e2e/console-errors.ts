import type { Page } from '@playwright/test';

/**
 * The one console-error collector used by the release gate and by the
 * isolated shader fault-injection check. Both tests must measure errors the
 * same way: every page error and every console message of type `error`, with
 * no filtering, deduplication or reclassification.
 */
export interface ConsoleErrorCollector {
  errors: string[];
}

export function collectConsoleErrors(page: Page): ConsoleErrorCollector {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return { errors };
}
