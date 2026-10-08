import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const data = fileURLToPath(new URL('../data/', import.meta.url));
const evidence = { startedAt: new Date().toISOString(), attempts: [] };
const profile = `${data}/browser-profile/reload-${Date.now()}`;
mkdirSync(profile, { recursive: true });
const context = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(), channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'], args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-first-run', '--disable-background-networking'] });
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const management = await context.newPage(); await management.goto('chrome://extensions');
  await management.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  evidence.developerMode = await management.evaluate(() => chrome.developerPrivate.getProfileConfiguration());
  await management.close();
  const url = `chrome-extension://${new URL(worker.url()).host}/popup.html`;
  let popup = await context.newPage(); await popup.goto(url);
  evidence.before = await popup.evaluate(async () => ({ reply: await chrome.runtime.sendMessage({ type: 'status' }), session: await chrome.storage.session.get('tabGroupBookmarkSession') }));
  await popup.evaluate(() => chrome.runtime.reload()).catch((error) => { evidence.requestError = String(error); });
  if (!popup.isClosed()) await popup.close();
  popup = await context.newPage();
  for (let i = 0; i < 30; i += 1) {
    try {
      await popup.goto(url);
      evidence.after = await popup.evaluate(async () => ({ reply: await chrome.runtime.sendMessage({ type: 'status' }), session: await chrome.storage.session.get('tabGroupBookmarkSession') }));
      evidence.result = 'passed'; break;
    } catch (error) { evidence.attempts.push({ at: Date.now(), error: String(error) }); await new Promise((done) => setTimeout(done, 200)); }
  }
  if (!evidence.after) {
    await popup.goto('chrome://extensions');
    evidence.management = await popup.evaluate(async () => ({ text: document.querySelector('extensions-manager')?.shadowRoot?.innerText, extensions: await chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true }) }));
    evidence.result = 'failed'; process.exitCode = 1;
  }
} finally {
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(`${data}/reload-diagnostic.json`, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify({ result: evidence.result, attempts: evidence.attempts.length, extensions: evidence.management?.extensions?.map(({ id, state, disableReasons, type, location }) => ({ id, state, disableReasons, type, location })) }));
  await context.close();
}
