import { readFile } from 'node:fs/promises';
import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';
import { respond } from '../src/test/exchange';
import type { FakeExchange } from '../src/test/exchange';

const NOW = Date.UTC(2024, 5, 15, 12, 30);
const symbol = (name: string, quote: string, extra = {}) => ({
  symbol: name,
  baseAsset: name.slice(0, name.indexOf(quote)),
  quoteAsset: quote,
  status: 'TRADING',
  ...extra,
});
const SPOT = [
  symbol('BTCUSDT', 'USDT'),
  symbol('ETHUSDT', 'USDT'),
  symbol('LUNAUSDT', 'USDT', { status: 'BREAK' }),
];
const COIN_M = [
  symbol('BTCUSD_PERP', 'USD', { pair: 'BTCUSD', contractType: 'PERPETUAL' }),
];
const HOSTS =
  /^https:\/\/((f|d)?api\.binance\.com|data-api\.binance\.vision)\//;

type Fake = FakeExchange & {
  /** Answers like a refusal without CORS headers. */
  down: (url: string) => boolean;
  /** Holds candle requests until it resolves. */
  hold?: Promise<void>;
};

const test = base.extend<{ exchange: Fake; problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('console', (message) => {
        const text = message.text();
        if (message.type() === 'error' && !text.includes('ERR_FAILED'))
          problems.push(text);
      });
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
  exchange: [
    async ({ page }, use) => {
      const exchange: Fake = {
        now: NOW,
        listedAt: Date.UTC(2020, 0, 1),
        calls: [],
        down: () => false,
      };
      await page.clock.setFixedTime(NOW);
      await page.route(HOSTS, async (route) => {
        const url = new URL(route.request().url());
        const path = `${url.origin}${url.pathname}`;
        if (path.includes('lines')) await exchange.hold;
        if (exchange.down(url.href)) return route.abort('failed');
        const headers = { 'access-control-allow-origin': '*' };
        if (path.endsWith('/exchangeInfo'))
          return route.fulfill({
            headers,
            json: { symbols: path.includes('dapi') ? COIN_M : SPOT },
          });
        if (path.endsWith('/ticker/24hr'))
          return route.fulfill({
            headers,
            json: SPOT.slice(0, 2).map(({ symbol: name }, i) => ({
              symbol: name,
              openPrice: '100',
              lastPrice: '110',
              quoteVolume: String(1000 - i),
            })),
          });
        const params = Object.fromEntries(url.searchParams);
        if (params.symbol?.startsWith('NOPE'))
          return route.fulfill({
            status: 400,
            headers,
            json: { code: -1121, msg: 'Invalid symbol.' },
          });
        return route.fulfill({
          headers,
          json: respond(exchange, path, params),
        });
      });
      await use(exchange);
    },
    { auto: true },
  ],
});

const interval = (page: Page, value: string) =>
  page
    .getByRole('group', { name: 'Interval' })
    .getByText(value, { exact: true });
const summary = (page: Page) => page.getByTestId('summary');

test('finds a symbol with the keyboard and keeps the view in the URL', async ({
  page,
  exchange,
}) => {
  await page.goto('/');
  await expect(summary(page)).toContainText('2024-06-15');
  await page.keyboard.press('/');
  const search = page.getByRole('combobox', { name: 'Search symbols' });
  await expect(search).toBeFocused();
  const options = page
    .getByRole('listbox', { name: 'Symbols' })
    .getByRole('option');
  await expect(options).toHaveCount(3);
  await expect(options.last()).toContainText('Not trading');
  await search.fill('eth');
  await search.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Symbol: ETHUSDT' }),
  ).toBeVisible();
  await interval(page, '1h').click();
  await expect(page).toHaveURL(/symbol=ETHUSDT&interval=1h/);
  await expect(summary(page)).toContainText('2024-06-15 12:00');
  expect(exchange.calls.at(-1)?.params).toMatchObject({
    symbol: 'ETHUSDT',
    interval: '1h',
  });
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Symbol: ETHUSDT' }),
  ).toBeVisible();
});

test('downloads exactly the closed candles of the chosen dates', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Interval', { exact: true }).last().selectOption('1h');
  await page.getByLabel('From').fill('2024-06-01');
  await page.getByLabel('Up to, not included').fill('2024-06-16');
  await expect(page.getByTestId('estimate')).toContainText('349 candles');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(
    'spot_BTCUSDT_1h_2024-06-01T00-00-00.000Z_2024-06-16T00-00-00.000Z.csv',
  );
  const lines = (await readFile(await download.path(), 'utf8'))
    .trimEnd()
    .split('\n');
  expect(lines[0]).toMatch(/^openTime,open,high,low,close,volume/);
  expect(lines[1]).toMatch(new RegExp(`^${Date.UTC(2024, 5, 1)},`));
  // 12:00 is still forming at 12:30.
  expect(lines.at(-1)).toMatch(new RegExp(`^${Date.UTC(2024, 5, 15, 11)},`));
  expect(lines).toHaveLength(1 + 14 * 24 + 12);
  await expect(page.getByText('Saved, 348 candles')).toBeVisible();
});

test('resumes a failed download, and cancels another', async ({
  page,
  exchange,
}) => {
  // Three immediate retries instead of seven seconds.
  await page.clock.install({ time: NOW });
  await page.goto('/?interval=1h&from=2024-01-01&to=2024-06-01');
  await expect(summary(page)).toBeVisible();
  let pages = 0;
  exchange.down = (url) =>
    url.includes(`startTime=`) && url.includes('limit=1000') && ++pages > 2;
  await page.getByRole('button', { name: 'Download CSV' }).click();
  await expect(async () => {
    await page.clock.runFor(1000);
    await expect(page.getByText('Stopped after 2,000 candles')).toBeVisible({
      timeout: 100,
    });
  }).toPass();
  await expect(page.getByText(/Binance did not answer/)).toBeVisible();
  exchange.down = () => false;
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(async () => {
    await page.clock.runFor(500);
    await expect(page.getByText('Saved, 3,648 candles')).toBeVisible({
      timeout: 100,
    });
  }).toPass();

  exchange.hold = new Promise(() => {});
  await page.getByRole('button', { name: 'Download CSV' }).click();
  await page
    .getByRole('button', { name: 'Cancel the BTCUSDT download' })
    .click();
  await expect(page.getByRole('progressbar')).toHaveCount(0);
});

test('draws the export dates on the chart and lets them be dragged', async ({
  page,
}) => {
  await page.goto('/?from=2024-05-01&to=2024-06-01');
  const start = page.getByRole('slider', { name: 'Export start' });
  const end = page.getByRole('slider', { name: 'Export end' });
  await expect(end).toHaveAttribute('aria-valuetext', '2024-06-01');
  const from = (await start.boundingBox())!;
  const to = (await end.boundingBox())!;
  // The month of May covers 31 daily candles.
  const day = (to.x - from.x) / 31;
  expect(day).toBeGreaterThan(3);
  await page.mouse.move(from.x + from.width / 2, from.y + 100);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + day * 10, from.y + 100, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(page.getByLabel('From')).toHaveValue('2024-05-11');
  await start.press('ArrowLeft');
  await expect(page.getByLabel('From')).toHaveValue('2024-05-10');
  await expect(page).toHaveURL(/from=2024-05-10&to=2024-06-01/);
});

test('loads older candles while scrolling back', async ({ page, exchange }) => {
  await page.goto('/?interval=1h&view=table');
  const table = page.getByRole('region', { name: 'Candles' });
  await expect(table.getByRole('rowheader').first()).toHaveText(
    '2024-06-15 12:00',
  );
  const before = exchange.calls.length;
  await table.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect
    .poll(() => table.getByRole('table').getAttribute('aria-rowcount'))
    .toBe('2001');
  expect(exchange.calls.length).toBe(before + 1);
});

test('explains a blocked market, and Spot falls back to the open host', async ({
  page,
  exchange,
}) => {
  exchange.down = (url) => !url.startsWith('https://data-api.binance.vision/');
  await page.goto('/');
  await expect(summary(page)).toBeVisible();
  await page.getByRole('group', { name: 'Market' }).getByText('COIN-M').click();
  await expect(page.getByText('BTCUSD_PERP did not load')).toBeVisible();
  await expect(
    page.getByText(/futures are also blocked in some countries/).first(),
  ).toBeVisible();
  exchange.down = () => false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(summary(page)).toBeVisible();
});

test('reports a symbol that Binance does not list', async ({
  page,
  problems,
}) => {
  await page.goto('/?symbol=NOPEUSDT');
  await expect(page.getByText('NOPEUSDT did not load')).toBeVisible();
  await expect(page.getByText(/does not list this symbol/)).toBeVisible();
  // The browser logs the HTTP 400 itself.
  problems.splice(0);
});

test('copies the equivalent CLI command', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?market=coin-m&kind=mark&from=2024-01-01&to=2024-02-01');
  await page.getByRole('button', { name: 'Copy CLI command' }).click();
  await expect(page.getByText('Command copied')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'npx binance-historical download --pair BTCUSD_PERP --market coin-m --kind mark --interval 1d --start 2024-01-01 --end 2024-02-01 --format csv --output .',
  );
});

test('rejects dates in the wrong order', async ({ page }) => {
  await page.goto('/?from=2024-01-01&to=2024-02-01');
  await page.getByLabel('From').fill('2024-03-01');
  await expect(
    page.getByText('The start must be before the end.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Download CSV' }),
  ).toBeDisabled();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });
  test('opens the download panel over the chart', async ({ page }) => {
    await page.goto('/');
    await expect(summary(page)).toBeVisible();
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    expect(width).toBe(375);
    const open = page.getByRole('button', { name: 'Download candles' });
    await open.click();
    await expect(
      page.getByRole('button', { name: 'Download CSV' }),
    ).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('button', { name: 'Download CSV' }),
    ).not.toBeInViewport();
    await open.click();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(open).toBeInViewport();
  });
});

test('writes several symbols into a folder without replacing a file', async ({
  page,
}) => {
  // The origin's private folder has the same interface as a folder the user picks.
  await page.addInitScript(() => {
    Object.assign(window, {
      showDirectoryPicker: () => navigator.storage.getDirectory(),
    });
  });
  await page.goto('/?from=2024-01-01&to=2024-02-01');
  await page
    .getByRole('button', { name: 'Add a symbol to the export' })
    .click();
  await page.getByRole('combobox', { name: 'Search symbols' }).fill('ETH');
  await expect(page.getByRole('option', { name: /^ETHUSDT/ })).toBeVisible();
  await page.keyboard.press('Enter');
  const button = page.getByRole('button', { name: 'Download 2 CSV files' });
  await button.click();
  await expect(page.getByText('Saved, 31 candles')).toHaveCount(2);
  await button.click();
  await expect(page.getByText('Saved, 31 candles')).toHaveCount(4);
  const files = await page.evaluate(async () => {
    const found: Record<string, number> = {};
    const folder = await navigator.storage.getDirectory();
    const entries = folder as unknown as AsyncIterable<
      [string, FileSystemFileHandle]
    >;
    for await (const [name, handle] of entries)
      found[name] = (await (await handle.getFile()).text()).split('\n').length;
    return found;
  });
  const name = (symbol: string, copy = '') =>
    `spot_${symbol}_1d_2024-01-01T00-00-00.000Z_2024-02-01T00-00-00.000Z${copy}.csv`;
  // A header, 31 days and the final line break.
  expect(files).toEqual({
    [name('BTCUSDT')]: 33,
    [name('ETHUSDT')]: 33,
    [name('BTCUSDT', ' (1)')]: 33,
    [name('ETHUSDT', ' (1)')]: 33,
  });
});

test('summarises the whole history of a symbol', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('group', { name: 'View' }).getByText('Insights').click();
  await expect(page).toHaveURL(/view=insights/);
  const report = page.getByRole('region', { name: 'Insights on BTCUSDT' });
  await expect(report.getByText('Since the first day')).toBeVisible();
  await expect(report.getByText('2020-01-01', { exact: true })).toBeVisible();
  const months = report
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: '2024' }) })
    .getByRole('cell');
  // Twelve months and the whole year; the exchange lives in June.
  await expect(months).toHaveCount(13);
  await expect(months.nth(5)).toHaveText(/%$/);
  await expect(months.nth(6)).toHaveText('');
  await expect(
    report.getByRole('figure', { name: /Distance from the highest close/ }),
  ).toBeVisible();
  await expect(report.getByText(/^Busiest: /)).toBeVisible();

  await page.goto('/?market=usd-m&kind=premium&view=insights');
  await expect(
    page.getByText('No insights for the premium index'),
  ).toBeVisible();
});

test('compares symbols from the first day they share', async ({
  page,
  exchange,
}) => {
  await page.goto('/?view=compare');
  const symbols = page
    .getByRole('list', { name: 'Symbols compared' })
    .getByRole('listitem')
    .filter({ hasText: 'USDT' });
  await expect(symbols).toHaveText([
    /^BTCUSDT.*%/,
    /^ETHUSDT.*%/,
    /^SOLUSDT.*%/,
  ]);
  await expect(page.getByTestId('comparison')).toHaveText(
    'Change from 2023-06-17 to 2024-06-15',
  );
  await page.getByRole('group', { name: 'Period' }).getByText('All').click();
  await expect(page.getByTestId('comparison')).toHaveText(
    'Change from 2020-01-01 to 2024-06-15',
  );
  await page.getByRole('checkbox', { name: 'Log scale' }).check();
  await expect(page).toHaveURL(/log=1/);
  await page
    .getByRole('button', { name: 'Remove SOLUSDT from the comparison' })
    .click();
  await expect(symbols).toHaveCount(2);
  await expect(page).toHaveURL(/vs=ETHUSDT(&|$)/);

  // One symbol that fails leaves the others in place.
  exchange.down = (url) => url.includes('LUNAUSDT');
  await page.goto('/?view=compare&vs=ETHUSDT,LUNAUSDT');
  await expect(page.getByRole('alert')).toContainText(
    'No daily candles for LUNAUSDT',
    { timeout: 15_000 },
  );
  await expect(symbols.nth(1)).toHaveText(/^ETHUSDT.*%/);
});

test('saves the chart as an image, on a logarithmic scale', async ({
  page,
}) => {
  await page.goto('/');
  await expect(summary(page)).toBeVisible();
  await page.getByRole('checkbox', { name: 'Log scale' }).check();
  await expect(page).toHaveURL(/log=1/);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save the chart as an image' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/BTCUSDT.*\.png$/);
  const image = await readFile(await download.path());
  expect(image.subarray(1, 4).toString()).toBe('PNG');
  expect(image.length).toBeGreaterThan(5000);
});
