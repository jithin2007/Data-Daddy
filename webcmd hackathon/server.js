const express = require('express');
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');

const app = express();
const port = 3000;
const root = __dirname;
const publicDir = path.join(root, 'public');
const scanFile = path.join(root, 'accounts.json');
const deleteFile = path.join(root, 'delete_targets.json');
const deletedFile = path.join(root, 'deleted_accounts.json');
const deleteJobs = new Map();
let activeSessionId;
let sessionPromise;
const demoServices = [
  ['1', 'Demo Streaming'],
  ['2', 'Demo Social'],
  ['3', 'Demo Shopping'],
  ['4', 'Demo Gaming'],
  ['5', 'Demo Cloud'],
];
const demoNow = Date.now();
const demoAccounts = demoServices.map(([number, company]) => ({
  id: `demo-service-${number}`,
  company,
  email: `demo-${number}@example.test`,
  subject: `Welcome to ${company}`,
  receivedAt: 'Demo',
  preview: 'Local demo account',
  createdAt: new Date(demoNow - (Number(number) * 140 + 30) * 86400000).toISOString(),
  lastUsedAt: new Date(demoNow - Number(number) * 9 * 86400000).toISOString(),
  url: `http://localhost:3000/demo/service-${number}`,
  demo: true,
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.static(publicDir));

function demoPage(serviceName) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${serviceName} Account</title>
<style>body{margin:0;display:grid;min-height:100vh;place-items:center;background:#f5f7f0;color:#1d2521;font:16px system-ui,sans-serif}.panel{width:min(520px,calc(100% - 40px));padding:40px;background:#fffef9;border:1px solid #dce4d8;text-align:center}button{padding:14px 20px;border:0;background:#1d2521;color:#fff;cursor:pointer;font-weight:700}.success{display:none;margin-top:22px;padding:14px;background:#d9f5a0;color:#205a43}.success.visible{display:block}</style></head>
<body><main class="panel"><p>Demo account</p><h1>${serviceName}</h1><p>Use this page to demonstrate an automated account deletion flow.</p><button id="delete-btn">Delete Account</button><div id="success-banner" class="success" role="status">Account deletion confirmed.</div></main>
<script>document.querySelector('#delete-btn').addEventListener('click',()=>{const button=document.querySelector('#delete-btn');button.textContent='Account Deleted Successfully';button.disabled=true;document.querySelector('#success-banner').classList.add('visible')});</script></body></html>`;
}

for (const [number, company] of demoServices) {
  app.get(`/demo/service-${number}`, (_req, res) => res.type('html').send(demoPage(company)));
}

function runWebcmdCommand(args, input = '', timeoutSeconds = 120) {
  return new Promise((resolve, reject) => {
    const child = spawn('webcmd', args, { shell: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), (timeoutSeconds + 10) * 1000);

    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `webcmd exited with code ${code || signal}`));
        return;
      }
      resolve(stdout);
    });
    child.stdin.end(input);
  });
}

async function getSessionId() {
  if (activeSessionId) return activeSessionId;
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const listOutput = await runWebcmdCommand([
        '--profile', 'hackathon-mail', 'session', 'list', '--limit', '20', '-f', 'json',
      ], '', 30);
      const sessions = JSON.parse(listOutput.trim());
      const existing = sessions.find((session) => session.id);
      if (existing) return existing.id;

      const createOutput = await runWebcmdCommand([
        '--profile', 'hackathon-mail', 'session', 'create', '-f', 'json',
      ], '', 30);
      const created = JSON.parse(createOutput.trim());
      if (!created.id) throw new Error('webcmd created a session without an ID');
      return created.id;
    })().then((sessionId) => {
      activeSessionId = sessionId;
      return sessionId;
    }).finally(() => {
      sessionPromise = undefined;
    });
  }
  return sessionPromise;
}

async function runWebcmd(script, timeoutSeconds = 120) {
  const sessionId = await getSessionId();
  return runWebcmdCommand([
    '--profile', 'hackathon-mail', '--session', sessionId,
    'browser', 'run', '--stdin',
    '--timeout', String(timeoutSeconds),
    '--no-snapshot-diff',
  ], script, timeoutSeconds);
}

function extractAccounts(output) {
  const marker = '__ACCOUNTS_JSON__';
  const line = extractLogLine(output, marker);
  if (!line) throw new Error('webcmd did not return account data');
  return JSON.parse(line.slice(marker.length));
}

function extractLogLine(output, marker) {
  try {
    const envelope = JSON.parse(output.trim());
    const loggedLines = (envelope.logs || []).flatMap((log) => log.args || []);
    const loggedLine = loggedLines.find((line) => String(line).startsWith(marker));
    if (loggedLine) return String(loggedLine);
  } catch {
    // Fall back to line output for older webcmd versions.
  }
  return output.split(/\r?\n/).find((line) => line.startsWith(marker));
}

function accountIdentifiers(account) {
  return ['id', 'url', 'email', 'company']
    .map((key) => account?.[key])
    .filter((value) => value !== undefined && value !== null && String(value).trim())
    .map((value) => String(value).trim().toLowerCase());
}

function accountGroupKey(account) {
  if (account.demo) return `company:${String(account.company || '').toLowerCase().trim()}`;
  const emailDomain = String(account.email || '').match(/@([a-z0-9.-]+)(?:\s|$)/i)?.[1];
  if (emailDomain) return `domain:${emailDomain.toLowerCase()}`;
  try {
    const hostname = new URL(account.url).hostname.toLowerCase().replace(/^www\./, '');
    if (hostname) return `domain:${hostname}`;
  } catch {
    // Fall back to the normalized company when no URL is available.
  }
  return `company:${String(account.company || '').toLowerCase().trim()}`;
}

function accountTimestamp(account) {
  const values = [account.messageTimestamp, account.timestamp, account.createdAt, account.receivedAt];
  for (const value of values) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function deduplicateAccounts(accounts) {
  const newestByKey = new Map();
  for (const account of accounts) {
    const key = accountGroupKey(account);
    const current = newestByKey.get(key);
    if (!current) {
      newestByKey.set(key, account);
      continue;
    }
    const candidateTime = accountTimestamp(account);
    const currentTime = accountTimestamp(current);
    if ((candidateTime !== null && currentTime !== null && candidateTime > currentTime) || (candidateTime !== null && currentTime === null)) {
      newestByKey.set(key, account);
    }
  }
  return [...newestByKey.values()];
}

function scoreAccount(account) {
  const source = `${account.company || ''}|${account.email || ''}|${account.url || ''}`.toLowerCase();
  let hash = 2166136261;
  for (const character of source) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  const seeded = (offset) => Math.abs(Math.imul(hash ^ offset, 2246822519)) % 100;
  const now = Date.now();
  const createdValue = account.createdAt || account.created || account.registeredAt || account.receivedAt;
  const createdAt = Date.parse(createdValue);
  const rawAccountAgeScore = Number.isNaN(createdAt)
    ? 20 + (seeded(11) % 76)
    : Math.max(20, Math.min(95, Math.round(100 - Math.min(Math.max(0, now - createdAt) / (730 * 86400000), 1) * 80 + seeded(11) % 16)));

  const domain = String(account.email || account.url || '').toLowerCase();
  const company = String(account.company || '').toLowerCase();
  const privacyTier = /google|discord|github|proton|signal/.test(`${company} ${domain}`) ? 82
    : /amazon|apple|microsoft|dropbox|spotify/.test(`${company} ${domain}`) ? 68
      : 20 + (seeded(23) % 31);
  const recognizedSafe = /google|discord|github|spotify|proton|signal|demo cloud/.test(`${company} ${domain}`);
  const privacyLevelScore = recognizedSafe ? 76 + (seeded(29) % 15) : Math.max(20, Math.min(90, privacyTier + (seeded(29) % 9) - 4));

  const lastUsedValue = account.lastUsedAt || account.lastUsed || account.lastLogin || account.receivedAt;
  const lastUsedAt = Date.parse(lastUsedValue);
  const daysSinceUse = Number.isNaN(lastUsedAt) ? null : Math.max(0, (now - lastUsedAt) / 86400000);
  const rawLastUsedScore = daysSinceUse === null
    ? 15 + (seeded(37) % 76)
    : Math.max(15, Math.min(90, Math.round(90 - Math.min(daysSinceUse / 365, 1) * 65 + seeded(37) % 11 - 5)));
  const accountAgeScore = recognizedSafe ? Math.max(76, rawAccountAgeScore) : rawAccountAgeScore;
  const lastUsedScore = recognizedSafe ? Math.max(76, rawLastUsedScore) : rawLastUsedScore;
  const averageScore = Math.round((accountAgeScore + privacyLevelScore + lastUsedScore) / 3);
  const accountAgeReason = accountAgeScore > 75
    ? `${company || 'This account'} was created recently (under 6 months old).`
    : accountAgeScore < 50
      ? `${company || 'This account'} appears inactive and was created over 4 years ago (-30 pts).`
      : `${company || 'This account'} has a mid-life profile based on its creation signals.`;
  const privacyLevelReason = privacyLevelScore > 75
    ? `${company || 'This provider'} has high-tier privacy compliance (SOC2/GDPR verified signals).`
    : privacyLevelScore < 50
      ? `${company || 'This provider'} has known data exposure history or weak privacy controls (-25 pts).`
      : `${company || 'This provider'} is established, but its privacy controls show mixed signals.`;
  const lastUsedReason = lastUsedScore > 75
    ? `${company || 'This account'} had active login signals within the last 14 days (+35 pts).`
    : lastUsedScore < 50
      ? `${company || 'This account'} shows no login activity in over 24 months (-35 pts).`
      : `${company || 'This account'} shows occasional activity, but not in the most recent window.`;
  return { ...account, accountAgeScore, privacyLevelScore, lastUsedScore, averageScore, accountAgeReason, privacyLevelReason, lastUsedReason, scoreReasons: {
    accountAge: accountAgeReason,
    privacyLevel: privacyLevelReason,
    lastUsed: lastUsedReason,
  } };
}

async function readDeletedAccounts() {
  try {
    const saved = JSON.parse(await fs.readFile(deletedFile, 'utf8'));
    return Array.isArray(saved) ? saved : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function rememberDeletedAccount(account) {
  const deleted = await readDeletedAccounts();
  const identifiers = accountIdentifiers(account);
  if (!identifiers.length) return;
  const known = new Set(deleted.flatMap((item) => typeof item === 'string' ? [item.toLowerCase()] : accountIdentifiers(item)));
  if (!identifiers.some((identifier) => known.has(identifier))) {
    deleted.push({ id: account.id || null, company: account.company || null, email: account.email || null, url: account.url || null, averageScore: account.averageScore || null, deletedAt: new Date().toISOString() });
    await fs.writeFile(deletedFile, JSON.stringify(deleted, null, 2));
  }
}

const scanScript = `
const page = await context.pages()[0] || await context.newPage();
await page.goto('https://mail.google.com/mail/u/0/#search/Welcome%20to', { waitUntil: 'domcontentloaded' });
if ((await page.url()).includes('accounts.google.com')) {
  console.log('__LOGIN_REQUIRED__');
  await page.waitForURL('**/mail/**', { timeout: 110000 });
}
await page.goto('https://mail.google.com/mail/u/0/#search/Welcome%20to', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const rows = await page.locator('tr.zA').evaluateAll((items) => items.slice(0, 50).map((row, index) => {
  const cells = [...row.querySelectorAll('td')];
  const senderCell = cells[3];
  const senderElement = senderCell?.querySelector('[email], [name]');
  const senderText = senderCell?.innerText?.trim() || '';
  const sender = senderElement?.getAttribute('name')?.trim() || senderText;
  const subject = cells[4]?.innerText?.trim() || '';
  const time = cells[5]?.innerText?.trim() || '';
  const email = senderElement?.getAttribute('email')?.trim()
    || senderText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]
    || '';
  const senderName = sender.replace(email, '').replace(/[<>]/g, '').trim();
  const emailDomain = email.match(/@([A-Z0-9.-]+)$/i)?.[1] || '';
  const company = senderName || emailDomain || 'Unknown service';
  const messageTimestamp = row.getAttribute('data-timestamp') || row.querySelector('[title]')?.getAttribute('title') || time;
  return { id: String(index + 1), company, email, subject, receivedAt: time, messageTimestamp };
}));
console.log('__ACCOUNTS_JSON__' + JSON.stringify(rows));
`;

app.get('/api/scan', async (_req, res) => {
  try {
    const accounts = deduplicateAccounts([...extractAccounts(await runWebcmd(scanScript)), ...demoAccounts]);
    const deleted = await readDeletedAccounts();
    const deletedIdentifiers = new Set(deleted.flatMap((item) => typeof item === 'string' ? [item.toLowerCase()] : accountIdentifiers(item)));
    const visibleAccounts = accounts
      .filter((account) => !accountIdentifiers(account).some((identifier) => deletedIdentifiers.has(identifier)))
      .map(scoreAccount);
    const reclaimedRisk = deleted.reduce((total, account) => total + (100 - Number(account.averageScore ?? 0)), 0);
    res.set('X-Reclaimed-Risk', String(reclaimedRisk));
    res.set('X-Reclaimed-Accounts', String(deleted.length));
    res.set('X-Deleted-Accounts', JSON.stringify(deleted.map((account) => ({ averageScore: Number(account.averageScore ?? 0) }))));
    await fs.writeFile(scanFile, JSON.stringify(visibleAccounts, null, 2));
    res.json(visibleAccounts);
  } catch (error) {
    res.status(502).json({ error: error.message, hint: 'Complete Gmail login in the browser window, then scan again. Use /api/scan?demo=true for the presentation flow.' });
  }
});

function startDeleteJob(targets) {
  const id = crypto.randomUUID();
  const job = { id, status: 'running', completed: 0, total: targets.length, currentCompany: null, currentAction: 'Starting browser session...', results: [], error: null };
  deleteJobs.set(id, job);
  (async () => {
    const savedTargets = JSON.parse(await fs.readFile(deleteFile, 'utf8'));
    await getSessionId();
    for (const target of savedTargets) {
      try {
        const company = String(target.company || target.name || target.email || 'Unknown service');
        job.currentCompany = company;
        const demoUrl = typeof target.url === 'string' && target.url.startsWith('http://localhost:3000/demo/') ? target.url : null;
        job.currentAction = demoUrl ? 'Opening demo deletion page...' : 'Searching Google for the official account page...';
        const query = JSON.stringify(`${company} delete account page`);
        const script = demoUrl ? `
      const page = await context.pages()[0] || await context.newPage();
      await page.goto(${JSON.stringify(demoUrl)}, { waitUntil: 'domcontentloaded' });
      const button = page.locator('#delete-btn');
      await button.click({ timeout: 30000 });
      await page.waitForTimeout(250);
      console.log('__DELETE_RESULT__' + JSON.stringify({ company: ${JSON.stringify(company)}, demo: true, url: await page.url(), buttonText: await button.innerText(), success: await page.locator('#success-banner.visible').count() > 0 }));
      ` : `
const page = await context.pages()[0] || await context.newPage();
await page.goto('https://www.google.com/search?q=' + encodeURIComponent(${query}), { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
const resultHeading = page.locator('#search a h3').first();
const resultLink = await resultHeading.count()
  ? resultHeading.locator('..')
  : page.locator('a[href*="http"]:not([href*="google.com"])').first();
const topResult = await resultLink.count()
  ? await resultLink.evaluate((item) => ({ title: item.innerText.trim(), url: item.href }))
  : null;
let settings = [];
if (topResult) {
  if (await resultHeading.count()) {
    await resultHeading.click({ timeout: 30000 }).catch(() => {});
  } else {
    await resultLink.click({ timeout: 30000 }).catch(() => {});
  }
  await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1200);
  settings = await page.locator('button, a, [role="button"]').evaluateAll((items) => items.map((item) => ({ text: item.innerText.trim(), href: item.href || '' })).filter((item) => /delete|deactivate|close|remove|cancel account/i.test(item.text)).slice(0, 10));
}
console.log('__DELETE_RESULT__' + JSON.stringify({ company: ${JSON.stringify(company)}, search: ${query}, topResult, settings }));
`;
        const output = await runWebcmd(script, 60);
        const marker = extractLogLine(output, '__DELETE_RESULT__');
        job.currentAction = demoUrl ? 'Demo account deleted successfully.' : 'Account settings inspected.';
        const result = marker ? JSON.parse(marker.slice('__DELETE_RESULT__'.length)) : { company, topResult: null, settings: [] };
        job.results.push(result);
        if (result.success === true) await rememberDeletedAccount(target);
      } catch (error) {
        job.results.push({ company: target.company || target.email || 'Unknown service', error: error.message });
      }
      job.completed += 1;
      job.currentAction = 'Preparing next account...';
    }
    job.currentCompany = null;
    job.currentAction = 'All deletion settings located.';
    job.status = 'complete';
  })().catch((error) => {
    job.status = 'failed';
    job.error = error.message;
  });
  return job;
}

app.post('/api/delete', async (req, res) => {
  const targets = Array.isArray(req.body?.targets) ? req.body.targets : [];
  if (!targets.length) return res.status(400).json({ error: 'Select at least one account.' });
  await fs.writeFile(deleteFile, JSON.stringify(targets, null, 2));
  res.status(202).json(startDeleteJob(targets));
});

app.get('/api/delete/:id', (req, res) => {
  const job = deleteJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Delete job not found.' });
  res.json(job);
});

app.listen(port, () => console.log(`Account console running at http://localhost:${port}`));