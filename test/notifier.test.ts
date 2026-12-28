import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import config from '../src/config';
import { alertCritical, alertInfo } from '../src/notifier';

const savedNotify = { ...config.notify };

function captureTelegram(): string[] {
  config.notify.telegramBotToken = 'test-token';
  config.notify.telegramChatId = 'test-chat';
  const texts: string[] = [];
  mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    texts.push((JSON.parse(String(init?.body)) as { text: string }).text);
    return new Response('{}', { status: 200 });
  });
  return texts;
}

afterEach(() => {
  mock.restoreAll();
  Object.assign(config.notify, savedNotify);
});

describe('Telegram alerts', () => {
  it('escapes a quote-gate reason and keeps our own tags', async () => {
    const texts = captureTelegram();
    await alertInfo('Radar swing', 'S&P: premarket 99.00 <= invalidation 100.00');
    assert.deepEqual(texts, [
      '<b>Radar swing</b>\nS&amp;P: premarket 99.00 &lt;= invalidation 100.00',
    ]);
  });

  it('escapes the title and an error page in a critical alert', async () => {
    const texts = captureTelegram();
    await alertCritical('A < B', '<html>502</html>');
    assert.deepEqual(texts, ['<b>CRITICAL — A &lt; B</b>\n&lt;html&gt;502&lt;/html&gt;']);
  });
});
