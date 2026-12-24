import { studio } from './listen.mjs';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';
const server = await studio(0);
let browser;
try {
  browser = await { chromium, firefox, webkit }[process.env.BROWSER ?? 'chromium'].launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.getByRole('heading', { name: 'Pulse' }).waitFor();
  assert.equal(await page.locator('nav button').count(), 22);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '.png' });
  await page.locator('#play').click();
  await page.waitForFunction(() => Number(document.querySelector('#seek').value) > 0.3);
  if (await page.locator('#ab').isEnabled()) {
    const t = Number(await page.locator('#seek').inputValue());
    await page.locator('#ab').click();
    await page.locator('#rendered').click();
    assert.ok(Number(await page.locator('#seek').inputValue()) >= t);
  }
  await page.locator('#attack').click();
  await page.getByRole('button', { name: 'Calm' }).click();
  await page.locator('#stop').click();
  const refs = await page.evaluate(() => fetch('/references').then((r) => r.json()));
  for (const [title, mp3] of [
    ['Finale · long opening', '06-theme-finale-v02b.mp3'],
    ['Riff combat', '19-riff-combat-v01.mp3'],
    ['Ship · quiet', '21-station-quiet-v02.mp3'],
    ['Quantum · pulse', '22-quantum-v02.mp3'],
  ]) {
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await page.getByRole('heading', { name: title }).waitFor();
    assert.equal(await page.locator('#ab').isEnabled(), refs.includes(mp3));
    assert.equal(await page.locator('#attack').isVisible(), title === 'Riff combat');
  }
  await page.locator('#mode').selectOption('notes');
  for (const title of ['Vast', 'Piano study A', 'Space combat']) {
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await page.getByRole('heading', { name: title }).waitFor();
    await page.locator('#play').click();
    await page.waitForFunction(() => Number(document.querySelector('#seek').value) > 0.12);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.meter b')].some((x) => parseFloat(x.style.width) > 0),
    );
    for (const command of ['Mute', 'Solo']) {
      const b = page.getByRole('button', { name: new RegExp(command) }).first();
      await b.click();
      assert.equal(await b.getAttribute('aria-pressed'), 'true');
      await b.click();
    }
    if (title === 'Space combat') await page.locator('#level').fill('0.4');
    await page.locator('canvas').first().click();
    await page.waitForFunction(() => Number(document.querySelector('#seek').value) > 10);
    await page.locator('#play').click();
    await page.getByRole('button', { name: /Play/ }).waitFor();
    await page.locator('#stop').click();
    assert.equal(await page.locator('#seek').inputValue(), '0');
  }
  await page.setViewportSize({ width: 390, height: 860 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-mobile.png' });
  assert.deepEqual(errors, []);
  console.log('Studio playback, meters, solo, mute, seek, pause, stop and mobile width passed.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
