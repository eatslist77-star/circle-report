// 써클 가설 체크 리포트 — 깃허브 버전 수집기
// GitHub Actions가 매시간 이 파일을 실행 → docs/data.json을 갱신 → GitHub Pages 대시보드가 그걸 읽음
// 로직은 앱스 스크립트 버전과 같고, '저장 위치'만 시트 → data.json 파일로 바뀜
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../docs/data.json', import.meta.url);
const TZ = 'Asia/Seoul';
const DAYS = 400; // 보관 기간(일). 계속 쌓지 않고 400일만 남겨서 파일이 무한히 커지지 않게

const MARKETS = [
  { key: 'CRCL', name: '써클 주가', symbol: 'CRCL', stooq: 'crcl.us', unit: '$', group: '써클' },
  { key: 'COIN', name: '코인베이스 (COIN)', symbol: 'COIN', stooq: 'coin.us', unit: '$', group: '크립토 주식' },
  { key: 'MSTR', name: '스트래티지 (MSTR)', symbol: 'MSTR', stooq: 'mstr.us', unit: '$', group: '크립토 주식' },
  { key: 'CRCA', name: '써클 2배 (CRCA)', symbol: 'CRCA', stooq: 'crca.us', unit: '$', group: '써클' },
  { key: 'CRCG', name: '써클 2배 (CRCG)', symbol: 'CRCG', stooq: 'crcg.us', unit: '$', group: '써클' },
  { key: 'BTC', name: '비트코인', symbol: 'BTC-USD', stooq: 'btcusd', unit: '$', group: '크립토' },
  { key: 'QQQ', name: '나스닥100 (QQQ)', symbol: 'QQQ', stooq: 'qqq.us', unit: '$', group: '미국 증시' },
  { key: 'SPY', name: 'S&P500 (SPY)', symbol: 'SPY', stooq: 'spy.us', unit: '$', group: '미국 증시' },
  { key: 'IWM', name: '러셀2000 (IWM)', symbol: 'IWM', stooq: 'iwm.us', unit: '$', group: '미국 증시' },
];
const STABLES = [
  { key: 'USDC', name: 'USDC 유통량', id: 2, unit: 'B', group: '스테이블코인' },
  { key: 'USDT', name: 'USDT 유통량', id: 1, unit: 'B', group: '스테이블코인' },
];
const ALERT = { key: 'CRCL', low: 35, high: 140 };
const ORDER = ['CRCL', 'COIN', 'MSTR', 'CRCA', 'CRCG', 'USDC', 'USDT', 'BTC', 'FG_CRYPTO', 'FG_STOCK', 'QQQ', 'SPY', 'IWM'];
const UA = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' };

/* ── 공통 도구 ── */
const ymd = (d, tz = TZ) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const nowKST = () => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date());

async function getJson(url, headers = UA) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/* ── 수집기 (앱스 스크립트 버전과 같은 로직) ── */
// 야후는 같은 서버에서 한꺼번에 요청하면 막음(429) → 한 번에 하나씩, 실패하면 잠깐 쉬고 다른 주소로 재시도
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fromYahoo(symbol, range = '1y', tries = 4) {
  const hosts = ['query1', 'query2'];
  let lastErr;
  for (let attempt = 0; attempt < tries; attempt++) {
    const host = hosts[attempt % 2];
    try {
      const j = await getJson(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`);
      const r = j.chart.result[0];
      const closes = r.indicators.quote[0].close;
      const pts = [];
      r.timestamp.forEach((t, i) => { if (closes[i] != null) pts.push([ymd(new Date(t * 1000), 'America/New_York'), closes[i]]); });
      const live = r.meta?.regularMarketPrice;
      if (live != null && pts.length) pts[pts.length - 1][1] = live;
      return pts;
    } catch (e) {
      lastErr = e;
      await sleep(2000 * (attempt + 1)); // 2초, 4초, 6초… 점점 길게 쉼
    }
  }
  throw new Error('야후 ' + (lastErr?.message || '실패'));
}

// 앱스 스크립트(구글 서버)가 이미 모아둔 데이터를 빌려옴 — 야후가 깃허브 서버는 막지만 구글 서버는 안 막아서
// 주소는 저장소 Settings → Secrets → APPS_SCRIPT_URL 에 넣어둠
let appsCache;
async function fromAppsScript(key) {
  const url = process.env.APPS_SCRIPT_URL;
  if (!url) throw new Error('앱스 주소(APPS_SCRIPT_URL) 없음');
  if (!appsCache) appsCache = getJson(url + (url.includes('?') ? '&' : '?') + 'format=json', {});
  const data = await appsCache;
  const it = (data.items || []).find(i => i.key === key);
  if (!it || !it.points || it.points.length < 5) throw new Error('앱스 스크립트에 ' + key + ' 없음');
  return it.points;
}

async function fromStooq(code) {
  const res = await fetch(`https://stooq.com/q/d/l/?s=${code}&i=d`, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('stooq HTTP ' + res.status);
  const rows = (await res.text()).trim().split('\n').slice(1).map(l => l.split(','));
  const pts = rows.filter(r => r[4] && !isNaN(+r[4])).map(r => [r[0], +r[4]]);
  if (!pts.length) throw new Error('stooq 데이터 없음');
  return pts.slice(-260);
}

async function fromLlama(id) {
  const arr = await getJson(`https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=${id}`);
  return arr.slice(-DAYS).map(d => [ymd(new Date(+d.date * 1000), 'UTC'), +(d.totalCirculating.peggedUSD / 1e9).toFixed(3)]);
}

async function fromCryptoFG() {
  const j = await getJson('https://api.alternative.me/fng/?limit=365');
  return j.data.map(d => [ymd(new Date(+d.timestamp * 1000), 'UTC'), +d.value]).reverse();
}

async function fromStockFG() {
  const start = ymd(new Date(Date.now() - 365 * 864e5), 'UTC');
  const j = await getJson(`https://production.dataviz.cnn.io/index/fearandgreed/graphdata/${start}`, {
    ...UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9',
    Referer: 'https://www.cnn.com/markets/fear-and-greed', Origin: 'https://www.cnn.com',
  });
  const byDay = {};
  (j.fear_and_greed_historical?.data || []).forEach(p => { byDay[ymd(new Date(p.x), 'America/New_York')] = Math.round(p.y); });
  byDay[ymd(new Date(), 'America/New_York')] = Math.round(j.fear_and_greed.score);
  return Object.keys(byDay).sort().map(d => [d, byDay[d]]);
}

// CNN이 막히면 야후 데이터로 근사치 계산 (모멘텀·변동성·안전자산·정크본드 4개 지표)
async function fromStockFGApprox() {
  const map = async s => Object.fromEntries(await fromYahoo(s, '2y'));
  let spy, vix, tlt, hyg, ief;
  const got = [];
  for (const sym of ['SPY', '^VIX', 'TLT', 'HYG', 'IEF']) { got.push(await map(sym)); await sleep(800); }
  [spy, vix, tlt, hyg, ief] = got;
  const days = Object.keys(spy).sort().filter(d => vix[d] && tlt[d] && hyg[d] && ief[d]);
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  const ret = (m, i, n) => m[days[i]] / m[days[i - n]] - 1;
  const comps = [[], [], [], []], out = [];
  for (let i = 125; i < days.length; i++) {
    const raw = [
      spy[days[i]] / avg(days.slice(i - 124, i + 1).map(d => spy[d])) - 1,
      -(vix[days[i]] / avg(days.slice(i - 49, i + 1).map(d => vix[d])) - 1),
      ret(spy, i, 20) - ret(tlt, i, 20),
      ret(hyg, i, 20) - ret(ief, i, 20),
    ];
    const scores = raw.map((v, k) => {
      comps[k].push(v);
      const win = comps[k].slice(-252);
      return win.length < 60 ? null : win.filter(x => x <= v).length / win.length * 100;
    });
    if (!scores.includes(null)) out.push([days[i], Math.round(avg(scores))]);
  }
  if (out.length < 5) throw new Error('근사치 계산용 데이터 부족');
  return out.slice(-365);
}

function jobs() {
  return [
    ...MARKETS.map(m => ({ ...m, run: async () => {
      // 1순위 앱스 스크립트 → 2순위 야후(1번만) → 3순위 스투크
      const errs = [];
      for (const fn of [() => fromAppsScript(m.key), () => fromYahoo(m.symbol, '1y', 1), () => fromStooq(m.stooq)]) {
        try { return await fn(); } catch (e) { errs.push(e.message); }
      }
      throw new Error(errs.join(' / '));
    } })),
    ...STABLES.map(s => ({ ...s, run: () => fromLlama(s.id) })),
    { key: 'FG_CRYPTO', name: '코인 공포탐욕', unit: 'idx', group: '시장 심리', run: fromCryptoFG },
    { key: 'FG_STOCK', name: '주식 공포탐욕 (CNN)', unit: 'idx', group: '시장 심리',
      run: () => fromStockFG().catch(async () => ({ pts: await fromStockFGApprox(), name: '주식 공포탐욕 (자체 계산 근사치)' })) },
  ];
}

/* ── 실행: 이전 data.json을 읽고 → 성공한 것만 교체 → 저장 ── */
let prev = { items: [] };
try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* 첫 실행 */ }
const prevBy = Object.fromEntries((prev.items || []).map(i => [i.key, i]));
const now = nowKST();

const results = [];
for (const j of jobs()) { results.push(await (async () => {
  const old = prevBy[j.key] || {};
  try {
    let pts = await j.run(), name = j.name;
    if (pts && pts.pts) { name = pts.name; pts = pts.pts; }
    if (!pts || pts.length < 5) throw new Error(`데이터가 너무 적음 (${pts ? pts.length : 0}개)`);
    return { key: j.key, name, unit: j.unit, group: j.group, ok: true, lastSuccess: now, lastTry: now, error: '', points: pts.slice(-DAYS) };
  } catch (e) {
    // 실패해도 이전 데이터는 그대로 유지. 0이나 빈칸으로 덮어쓰지 않음
    return { key: j.key, name: old.name || j.name, unit: j.unit, group: j.group, ok: false,
             lastSuccess: old.lastSuccess || '', lastTry: now, error: String(e.message || e).slice(0, 200), points: old.points || [] };
  }
})()); await sleep(1000); } // 한 번에 하나씩, 1초 간격 (야후 차단 방지)


const items = ORDER.map(k => results.find(r => r.key === k)).filter(Boolean);
await writeFile(OUT, JSON.stringify({ generatedAt: now, alert: ALERT, items }));
items.forEach(i => console.log(`${i.ok ? '✅' : '❌'} ${i.name}${i.ok ? ` (${i.points.length}일)` : ' → ' + i.error}`));
const fails = items.filter(i => !i.ok).length;
console.log(`\n완료: ${items.length - fails}/${items.length} 성공`);
// 전부 실패하면 Actions를 빨간불로 표시 (= 실패 감지)
if (fails === items.length) process.exit(1);
