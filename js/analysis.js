// ── 分析タブ ────────────────────────────────────────────────
// 記録から曜日・月/季節・相関・リズムの傾向を端末内で集計する（API は AI 講評のときだけ使う）

const AN_MIN_RECORDS = 7;   // これ未満なら分析しない
const AN_MIN_CORR_N  = 8;   // 相関を出す最低件数
const AN_MIN_GROUP_N = 3;   // 曜日・グループ比較の最低件数
const AN_MIN_SEASON_N = 5;  // 季節比較の最低件数

const AnState = {
  period: 'all',
  wdMetric: 'dur',
  moMetric: 'dur',
  focus: 'score',
  pair: null,       // 散布図に出す相手の変数
  data: null,       // 直近の集計結果（AI 講評で使う）
};

// 変数の定義。kind: time=時刻(小数時間) / min=分 / score=点 / count=回
const AN_VARS = {
  score:   { label: 'スコア',         kind: 'score', up: '高い', down: '低い' },
  bed:     { label: '就寝時刻',       kind: 'time',  up: '遅い', down: '早い' },
  wake:    { label: '起床時刻',       kind: 'time',  up: '遅い', down: '早い' },
  mid:     { label: '睡眠の中央時刻', kind: 'time',  up: '遅い', down: '早い' },
  dur:     { label: '睡眠時間',       kind: 'min',   up: '長い', down: '短い' },
  night:   { label: '夜間睡眠',       kind: 'min',   up: '長い', down: '短い' },
  deep:    { label: '深い睡眠',       kind: 'min',   up: '長い', down: '短い' },
  rem:     { label: 'レム睡眠',       kind: 'min',   up: '長い', down: '短い' },
  light:   { label: '浅い睡眠',       kind: 'min',   up: '長い', down: '短い' },
  awake:   { label: '覚醒回数',       kind: 'count', up: '多い', down: '少ない' },
  nap:     { label: '仮眠時間',       kind: 'min',   up: '長い', down: '短い' },
  prevDur: { label: '前夜の睡眠時間', kind: 'min',   up: '長い', down: '短い' },
};

const AN_METRICS    = ['dur', 'bed', 'wake', 'score', 'awake', 'deep'];          // 曜日・月グラフ
const AN_FOCUS      = ['score', 'wake', 'awake', 'bed', 'dur', 'deep'];          // 相関の主役
const AN_CORR_VARS  = ['score', 'bed', 'wake', 'dur', 'deep', 'rem', 'light', 'awake', 'nap', 'prevDur'];
const AN_DOW        = ['日', '月', '火', '水', '木', '金', '土'];
const AN_DOW_ORDER  = [1, 2, 3, 4, 5, 6, 0];                                     // 月〜日の順で表示
const AN_SEASONS    = [
  { key: 'spring', label: '春', icon: '🌸', months: [2, 3, 4] },
  { key: 'summer', label: '夏', icon: '☀️', months: [5, 6, 7] },
  { key: 'autumn', label: '秋', icon: '🍁', months: [8, 9, 10] },
  { key: 'winter', label: '冬', icon: '❄️', months: [11, 0, 1] },
];
const AN_METRIC_SHORT = { dur: '睡眠時間', bed: '就寝', wake: '起床', score: 'スコア', awake: '覚醒回数', deep: '深い睡眠' };

// ── 数値ヘルパー ────────────────────────────────────────────
const anIsNum = v => typeof v === 'number' && !isNaN(v);
const anMean  = a => { const v = a.filter(anIsNum); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
function anSd(a) {
  const v = a.filter(anIsNum);
  if (v.length < 2) return null;
  const m = anMean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
}
function anPearson(pairs) {
  const p = pairs.filter(([x, y]) => anIsNum(x) && anIsNum(y));
  const n = p.length;
  if (n < 3) return { r: null, n };
  const mx = anMean(p.map(q => q[0])), my = anMean(p.map(q => q[1]));
  let sxy = 0, sxx = 0, syy = 0;
  p.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; });
  if (!sxx || !syy) return { r: null, n };
  return { r: sxy / Math.sqrt(sxx * syy), n };
}
// おおよそ p<0.05 の目安（|r| ≥ 2/√n）
const anSignificant = (r, n) => r != null && n >= AN_MIN_CORR_N && Math.abs(r) >= 2 / Math.sqrt(n);
function anStrength(r) {
  const a = Math.abs(r);
  return a < 0.2 ? 'ほぼ無関係' : a < 0.4 ? '弱い' : a < 0.6 ? '中くらい' : '強い';
}

// ── 表示フォーマット ────────────────────────────────────────
function anHHMM(hours) {
  if (!anIsNum(hours)) return '--';
  const t = Math.round(hours * 60);
  const h = Math.floor(t / 60) % 24, m = ((t % 60) + 60) % 60;
  return `${String((h + 24) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
function anMinText(m) {
  const a = Math.round(Math.abs(m));
  if (a < 60) return `${a}分`;
  return `${Math.floor(a / 60)}時間${a % 60 ? (a % 60) + '分' : ''}`;
}
function anFmt(key, v) {
  if (!anIsNum(v)) return '--';
  const kind = AN_VARS[key].kind;
  if (kind === 'time')  return anHHMM(v);
  if (kind === 'min')   return formatDuration(Math.round(v));
  if (kind === 'score') return `${Math.round(v)}点`;
  return `${Math.round(v * 10) / 10}回`;
}
// 平均との差をグラフ単位に（時刻・分 → 分、点、回）
function anDevValue(key, delta) {
  if (!anIsNum(delta)) return null;
  const kind = AN_VARS[key].kind;
  if (kind === 'time') return Math.round(delta * 60);
  if (kind === 'count') return Math.round(delta * 10) / 10;
  return Math.round(delta);
}
const anDevUnit = key => ({ time: '分', min: '分', score: '点', count: '回' }[AN_VARS[key].kind]);
function anFmtDev(key, delta) {
  const v = anDevValue(key, delta);
  if (v == null) return '--';
  const sign = v > 0 ? '+' : v < 0 ? '−' : '±';
  const kind = AN_VARS[key].kind;
  if (kind === 'time' || kind === 'min') return `${sign}${anMinText(v)}`;
  return `${sign}${Math.abs(v)}${anDevUnit(key)}`;
}
// 時刻の差を「N分遅く/早く」で
function anLaterText(deltaHours) {
  const m = Math.round(deltaHours * 60);
  return m >= 0 ? `${anMinText(m)}遅く` : `${anMinText(m)}早く`;
}

// ── 行データ作成 ────────────────────────────────────────────
function anPrepare(allRecords, period) {
  const byDate = new Map(allRecords.map(r => [r.date, r]));
  let records = allRecords;
  let fromYMD = null;
  if (period !== 'all') {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    from.setDate(from.getDate() - Number(period) + 1);
    fromYMD = toYMD(from);
    records = allRecords.filter(r => r.date >= fromYMD);
  }

  // Huawei のスコアが十分あればそれだけを使う（内部計算スコアは睡眠時間などから作るので相関が水増しされる）
  const huaweiN    = records.filter(r => r.sleep_score != null).length;
  const useHuawei  = huaweiN >= Math.max(AN_MIN_CORR_N, records.length * 0.5);
  const hm = s => { if (!s) return null; const [h, m] = s.split(':').map(Number); return h + m / 60; };
  const shift = (ymd, d) => { const x = new Date(ymd + 'T00:00:00'); x.setDate(x.getDate() + d); return toYMD(x); };

  const rows = records.map(r => {
    const d    = new Date(r.date + 'T00:00:00');
    const bed  = r.bedtime ? toDecimalHour(r.bedtime) : null;     // 0:30 → 24.5 のように夜を連続値に
    const wake = hm(r.wake_time);
    const dur  = r.sleep_duration_min ?? null;
    const nap  = r.nap_min ?? 0;
    const prev = byDate.get(shift(r.date, -1));
    return {
      date: r.date,
      nightDow: (d.getDay() + 6) % 7,       // 記録日は起床日なので、その夜の曜日は前日
      month: r.date.slice(0, 7),
      monthIdx: d.getMonth(),
      bed, wake,
      mid: bed != null && wake != null ? (bed + wake + 24) / 2 : null,
      dur,
      night: dur != null ? dur - nap : null,
      deep: r.deep_sleep_min ?? null,
      rem: r.rem_sleep_min ?? null,
      light: r.light_sleep_min ?? null,
      awake: r.awake_count ?? null,
      nap,
      score: useHuawei ? (r.sleep_score ?? null) : (r.sleep_score ?? sleepScore(r)),
      prevDur: prev?.sleep_duration_min ?? null,
      nextDate: shift(r.date, 1),
    };
  });
  return { rows, useHuawei, records, fromYMD };
}

// ── 集計 ───────────────────────────────────────────────────
function anGroupStats(rows, key, groupFn, groups) {
  const overall = anMean(rows.map(r => r[key]));
  return {
    overall,
    groups: groups.map(g => {
      const vals = rows.filter(r => groupFn(r) === g.id).map(r => r[key]).filter(anIsNum);
      const mean = anMean(vals);
      return { ...g, n: vals.length, mean, dev: mean != null && overall != null ? mean - overall : null };
    }),
  };
}

function anWeekday(rows, key) {
  return anGroupStats(rows, key, r => r.nightDow,
    AN_DOW_ORDER.map(d => ({ id: d, label: AN_DOW[d] })));
}

function anWeekVsWeekend(rows) {
  const isWeekend = r => r.nightDow === 5 || r.nightDow === 6;   // 金・土の夜
  const keys = ['bed', 'wake', 'mid', 'dur', 'score', 'awake'];
  return keys.map(key => {
    const wd = rows.filter(r => !isWeekend(r)).map(r => r[key]).filter(anIsNum);
    const we = rows.filter(isWeekend).map(r => r[key]).filter(anIsNum);
    const a = anMean(wd), b = anMean(we);
    return { key, weekday: a, weekend: b, nWd: wd.length, nWe: we.length,
             diff: a != null && b != null && wd.length >= AN_MIN_GROUP_N && we.length >= AN_MIN_GROUP_N ? b - a : null };
  });
}

function anMonthly(rows, key) {
  const months = [...new Set(rows.map(r => r.month))].sort();
  return anGroupStats(rows, key, r => r.month, months.map(m => {
    const [y, mm] = m.split('-').map(Number);
    return { id: m, label: `${mm}月`, year: y };
  }));
}

function anSeasonal(rows, key) {
  return anGroupStats(rows, key,
    r => AN_SEASONS.find(s => s.months.includes(r.monthIdx)).key,
    AN_SEASONS.map(s => ({ id: s.key, label: s.label, icon: s.icon })));
}

function anCorrelations(rows, focus) {
  return AN_CORR_VARS.filter(k => k !== focus).map(k => {
    const { r, n } = anPearson(rows.map(row => [row[k], row[focus]]));
    return { key: k, r, n, significant: anSignificant(r, n) };
  }).filter(c => c.r != null && c.n >= AN_MIN_CORR_N)
    .sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
}

function anRegularity(rows) {
  const sd = k => { const s = anSd(rows.map(r => r[k])); return s != null ? Math.round(s * 60) : null; };
  return { bed: sd('bed'), wake: sd('wake'), mid: sd('mid') };
}
const anRegLabel = m => m == null ? '' : m <= 30 ? 'とても安定' : m <= 45 ? '安定' : m <= 60 ? 'ややばらつき' : '不規則';

// 寝不足（平均より1時間以上短い）の翌日
function anRebound(rows) {
  const byDate = new Map(rows.map(r => [r.date, r]));
  const avg = anMean(rows.map(r => r.dur));
  if (avg == null) return null;
  const pairs = rows.filter(r => anIsNum(r.dur) && r.dur < avg - 60)
    .map(r => byDate.get(r.nextDate)).filter(nx => nx && anIsNum(nx.dur));
  if (pairs.length < AN_MIN_GROUP_N) return { n: pairs.length };
  const scoreAvg = anMean(rows.map(r => r.score));
  const nextScore = anMean(pairs.map(p => p.score));
  return {
    n: pairs.length,
    durDiff: anMean(pairs.map(p => p.dur)) - avg,
    bedDiff: anMean(pairs.map(p => p.bed)) != null ? anMean(pairs.map(p => p.bed)) - anMean(rows.map(r => r.bed)) : null,
    scoreDiff: nextScore != null && scoreAvg != null ? nextScore - scoreAvg : null,
  };
}

// 仮眠した日の夜（＝翌日の記録）と、全体平均の比較
function anNapEffect(rows) {
  const byDate = new Map(rows.map(r => [r.date, r]));
  const napDays = rows.filter(r => r.nap > 0);
  const next = napDays.map(r => byDate.get(r.nextDate)).filter(Boolean);
  if (next.length < AN_MIN_GROUP_N) return { napDays: napDays.length, n: next.length };
  const d = (k) => { const a = anMean(next.map(x => x[k])), b = anMean(rows.map(x => x[k])); return a != null && b != null ? a - b : null; };
  return { napDays: napDays.length, n: next.length, bedDiff: d('bed'), nightDiff: d('night'), scoreDiff: d('score'), awakeDiff: d('awake') };
}

// 「◯時より前に寝た日」のスコア差が最大になる境目
function anBedThreshold(rows) {
  const cand = [22.5, 23, 23.5, 24, 24.5, 25, 25.5];
  const valid = rows.filter(r => anIsNum(r.bed) && anIsNum(r.score));
  // 片側が数件しかない分け方は偶然の差が出やすいので、両側とも全体の20%以上ある境目だけを候補にする
  const minSide = Math.max(AN_MIN_GROUP_N, Math.ceil(valid.length * 0.2));
  let best = null;
  cand.forEach(t => {
    const early = valid.filter(r => r.bed < t);
    const late  = valid.filter(r => r.bed >= t);
    if (early.length < minSide || late.length < minSide) return;
    const diff = anMean(early.map(r => r.score)) - anMean(late.map(r => r.score));
    if (!best || Math.abs(diff) > Math.abs(best.diff)) best = { t, diff, nEarly: early.length, nLate: late.length };
  });
  return best;
}

// 覚醒が多い夜（平均+1回以上）とそれ以外の比較
function anAwakeGroups(rows) {
  const avg = anMean(rows.map(r => r.awake));
  if (avg == null) return null;
  const hi = rows.filter(r => anIsNum(r.awake) && r.awake >= avg + 1);
  const lo = rows.filter(r => anIsNum(r.awake) && r.awake < avg + 1);
  if (hi.length < AN_MIN_GROUP_N || lo.length < AN_MIN_GROUP_N) return null;
  const d = k => { const a = anMean(hi.map(x => x[k])), b = anMean(lo.map(x => x[k])); return a != null && b != null ? a - b : null; };
  return { threshold: Math.ceil(avg + 1), nHi: hi.length, nLo: lo.length, scoreDiff: d('score'), bedDiff: d('bed'), durDiff: d('dur'), deepDiff: d('deep') };
}

// ── 最近の傾向：期間の直近およそ1/3 を期間全体と比べる ─────────────
// 期間全体との差を表示しつつ、変化の確からしさは「直近」と「それ以前」の Welch の t 値で判定する
const AN_RECENT_KEYS = ['bed', 'wake', 'dur', 'score', 'awake', 'deep', 'rem'];
const AN_RECENT_THRESHOLD = { bed: 15, wake: 15, dur: 15, score: 3, awake: 0.3, deep: 8, rem: 8 };  // 表示単位（分・点・回）

function anWelchT(a, b) {
  const x = a.filter(anIsNum), y = b.filter(anIsNum);
  if (x.length < 2 || y.length < 2) return null;
  const vx = anSd(x) ** 2 / x.length, vy = anSd(y) ** 2 / y.length;
  if (!(vx + vy)) return null;
  return (anMean(x) - anMean(y)) / Math.sqrt(vx + vy);
}
const AN_CHANGE_SHORT = { 'はっきりした変化': 'はっきり', 'やや変化': 'やや', '誤差の範囲': '誤差程度', 'ほぼ変化なし': 'なし' };
const anChangeLabel = t => t == null ? '' : Math.abs(t) >= 2.5 ? 'はっきりした変化' : Math.abs(t) >= 1.5 ? 'やや変化' : '誤差の範囲';

function anRecentTrend(rows, fromYMD) {
  if (!rows.length) return null;
  const dates = rows.map(r => r.date).sort();
  const end   = new Date(dates[dates.length - 1] + 'T00:00:00');
  // データが期間より短い場合は、実際にデータがある範囲を基準にする
  const startYMD = fromYMD && fromYMD > dates[0] ? fromYMD : dates[0];
  const start = new Date(startYMD + 'T00:00:00');
  const spanDays   = Math.round((end - start) / 86400000) + 1;
  const recentDays = Math.max(7, Math.round(spanDays / 3));
  const rFrom = new Date(end);
  rFrom.setDate(rFrom.getDate() - recentDays + 1);
  const recentFrom = toYMD(rFrom);

  const recent  = rows.filter(r => r.date >= recentFrom);
  const earlier = rows.filter(r => r.date <  recentFrom);
  const base = { recentDays, recentFrom, recentTo: toYMD(end), nRecent: recent.length, nEarlier: earlier.length, nAll: rows.length };
  if (recent.length < AN_MIN_GROUP_N || earlier.length < AN_MIN_GROUP_N) return { ...base, enough: false };

  const items = AN_RECENT_KEYS.map(key => {
    const rv = recent.map(r => r[key]), av = rows.map(r => r[key]), ev = earlier.map(r => r[key]);
    const rm = anMean(rv), am = anMean(av);
    if (rm == null || am == null) return null;
    const diff = rm - am;
    const t = anWelchT(rv, ev);
    const big = Math.abs(anDevValue(key, diff)) >= AN_RECENT_THRESHOLD[key];
    return { key, recent: rm, period: am, diff, t, notable: big && t != null && Math.abs(t) >= 1.5,
             // 差が小さければ統計的に確かでも「ほぼ変化なし」
             change: big ? anChangeLabel(t) : 'ほぼ変化なし',
             nRecent: rv.filter(anIsNum).length };
  }).filter(Boolean);

  // 就寝時刻のばらつき（標準偏差）の変化
  const sdR = anSd(recent.map(r => r.bed)), sdA = anSd(rows.map(r => r.bed));
  const regularity = sdR != null && sdA != null
    ? { recent: Math.round(sdR * 60), period: Math.round(sdA * 60), notable: Math.abs(sdR - sdA) * 60 >= 10 && recent.length >= 5 }
    : null;

  // 仮眠する日の割合
  const napRate = rs => rs.length ? rs.filter(r => r.nap > 0).length / rs.length : null;
  const nr = napRate(recent), na = napRate(rows);
  const nap = nr != null && na != null && (nr > 0 || na > 0)
    ? { recent: Math.round(nr * 100), period: Math.round(na * 100), notable: Math.abs(nr - na) >= 0.1 && recent.length >= 5 }
    : null;

  return { ...base, enough: true, items, regularity, nap };
}

// 変化を文章に
function anRecentSentence(it) {
  const k = it.key, d = it.diff, lbl = AN_VARS[k].label;
  const kind = AN_VARS[k].kind;
  if (kind === 'time')  return `${lbl}が${anLaterText(d)}なっている（${anFmt(k, it.period)} → ${anFmt(k, it.recent)}）`;
  if (kind === 'min')   return `${lbl}が${anMinText(d)}${d >= 0 ? '長く' : '短く'}なっている（${anFmt(k, it.period)} → ${anFmt(k, it.recent)}）`;
  if (kind === 'score') return `${lbl}が${Math.abs(Math.round(d))}点${d >= 0 ? '高く' : '低く'}なっている（${anFmt(k, it.period)} → ${anFmt(k, it.recent)}）`;
  return `${lbl}が${Math.abs(Math.round(d * 10) / 10)}回${d >= 0 ? '多く' : '少なく'}なっている（${anFmt(k, it.period)} → ${anFmt(k, it.recent)}）`;
}

// ── 気づき（目立つ傾向を文章化して重要度順に） ─────────────────
function anInsights(A) {
  const out = [];
  const push = (icon, text, weight) => { if (weight >= 1) out.push({ icon, text, weight }); };

  // 最近の変化（はっきりしたものを最大2つ）
  if (A.recent?.enough) {
    A.recent.items.filter(it => it.notable && Math.abs(it.t) >= 2)
      .sort((a, b) => Math.abs(b.t) - Math.abs(a.t)).slice(0, 2)
      .forEach(it => push('📈', `最近（直近${A.recent.recentDays}日）は${anRecentSentence(it)}`, Math.abs(it.t) / 1.5));
  }

  const mid = A.weekVsWeekend.find(x => x.key === 'mid');
  if (mid?.diff != null) {
    const m = Math.round(mid.diff * 60);
    push('🌀', `週末の夜は平日より睡眠の中央時刻が${anMinText(m)}${m >= 0 ? '遅い' : '早い'}（いわゆる社会的時差ぼけ${Math.abs(m) >= 60 ? '。月曜がつらくなりやすい差です' : ''}）`, Math.abs(m) / 30);
  }

  const wdText = (key, g) => {
    const name = `${g.label}曜の夜`;
    if (key === 'bed')   return `${name}は平均より${anLaterText(g.dev)}寝ている（${anFmt('bed', g.mean)}）`;
    if (key === 'wake')  return `${AN_DOW[(g.id + 1) % 7]}曜の朝は平均より${anLaterText(g.dev)}起きている（${anFmt('wake', g.mean)}）`;
    if (key === 'dur')   return `${name}の睡眠は平均より${anMinText(g.dev)}${g.dev >= 0 ? '長い' : '短い'}（${anFmt('dur', g.mean)}）`;
    if (key === 'score') return `${name}のスコアは平均より${Math.abs(Math.round(g.dev))}点${g.dev >= 0 ? '高い' : '低い'}`;
    return '';
  };
  [['bed', 30, 60], ['wake', 30, 60], ['dur', 30, 1], ['score', 5, 1]].forEach(([key, th, mul]) => {
    const g = A.weekdayAll[key].groups.filter(x => x.n >= AN_MIN_GROUP_N && x.dev != null)
      .sort((a, b) => Math.abs(b.dev) - Math.abs(a.dev))[0];
    if (!g) return;
    const size = Math.abs(g.dev) * mul;
    push('📅', wdText(key, g), size / th);
  });

  if (A.bedThreshold && Math.abs(A.bedThreshold.diff) >= 4) {
    const t = A.bedThreshold;
    push('🛏️', `${anHHMM(t.t)}より前に寝た日はスコアが平均${Math.abs(Math.round(t.diff))}点${t.diff >= 0 ? '高い' : '低い'}（前 ${t.nEarly}件 / 後 ${t.nLate}件）`, Math.abs(t.diff) / 4);
  }

  // 相関の気づきは最大2つ。就寝⇔起床のような当たり前の組み合わせと、同じ組の重複は除く
  const obvious = new Set(['bed|wake', 'wake|bed', 'dur|light', 'light|dur', 'dur|deep', 'deep|dur', 'dur|rem', 'rem|dur']);
  const usedPairs = new Set();
  let corrCount = 0;
  ['score', 'awake', 'wake'].forEach(focus => {
    if (corrCount >= 2 || (focus === 'score' && !A.useHuawei)) return;
    // スコアは結果側の指標なので、覚醒・起床の「原因候補」としては扱わない
    const c = A.corr[focus].find(x => x.significant && Math.abs(x.r) >= 0.3 && x.key !== 'score' &&
      !obvious.has(`${focus}|${x.key}`) && !usedPairs.has([focus, x.key].sort().join('|')));
    if (!c) return;
    usedPairs.add([focus, c.key].sort().join('|'));
    corrCount++;
    const X = AN_VARS[c.key], Y = AN_VARS[focus];
    push('🔗', `${X.label}が${X.up}ほど、${Y.label}が${c.r > 0 ? Y.up : Y.down}傾向（r=${c.r > 0 ? '+' : ''}${c.r.toFixed(2)}、${anStrength(c.r)}相関）`, Math.abs(c.r) / 0.3);
  });

  if (A.awakeGroups?.scoreDiff != null && Math.abs(A.awakeGroups.scoreDiff) >= 4) {
    const g = A.awakeGroups;
    push('⏰', `夜中に${g.threshold}回以上目覚めた夜はスコアが${Math.abs(Math.round(g.scoreDiff))}点${g.scoreDiff >= 0 ? '高い' : '低い'}${g.bedDiff != null && Math.abs(g.bedDiff) >= 0.33 ? `。就寝も${anLaterText(g.bedDiff)}なりがち` : ''}`, Math.abs(g.scoreDiff) / 5);
  }

  const seasons = A.seasonAll.dur.groups.filter(s => s.n >= AN_MIN_SEASON_N && s.mean != null);
  if (seasons.length >= 2) {
    const hi = seasons.reduce((a, b) => a.mean > b.mean ? a : b), lo = seasons.reduce((a, b) => a.mean < b.mean ? a : b);
    const d = hi.mean - lo.mean;
    push('🍂', `${hi.label}は${lo.label}より平均${anMinText(d)}長く寝ている（${anFmt('dur', hi.mean)} / ${anFmt('dur', lo.mean)}）`, d / 20);
  }

  const reg = A.regularity.bed;
  if (reg != null) {
    if (reg > 60) push('📏', `就寝時刻のばらつきが大きめ（±${reg}分）。毎晩の時刻をそろえるとリズムが安定しやすくなります`, reg / 60);
    else if (reg <= 30) push('📏', `就寝時刻はとても安定しています（±${reg}分）`, 1);
  }

  if (A.rebound?.durDiff != null && A.rebound.durDiff >= 30) {
    push('🔋', `寝不足の翌日は平均より${anMinText(A.rebound.durDiff)}長く寝て取り戻している（${A.rebound.n}回）`, A.rebound.durDiff / 30);
  }

  if (A.nap?.bedDiff != null && Math.abs(A.nap.bedDiff) >= 0.33) {
    push('😴', `仮眠した日の夜は就寝が平均より${anLaterText(A.nap.bedDiff)}なる（${A.nap.n}回）`, Math.abs(A.nap.bedDiff) * 60 / 20);
  }

  return out.sort((a, b) => b.weight - a.weight).slice(0, 6);
}

// ── まとめて集計 ────────────────────────────────────────────
function anAnalyze(period) {
  const { rows, useHuawei, records, fromYMD } = anPrepare(Storage.getAll(), period);
  if (rows.length < AN_MIN_RECORDS) return { rows, enough: false };

  const A = { rows, useHuawei, records, enough: true, period };
  A.weekdayAll = {}; A.monthAll = {}; A.seasonAll = {};
  AN_METRICS.forEach(k => {
    A.weekdayAll[k] = anWeekday(rows, k);
    A.monthAll[k]   = anMonthly(rows, k);
    A.seasonAll[k]  = anSeasonal(rows, k);
  });
  A.weekVsWeekend = anWeekVsWeekend(rows);
  A.corr = {};
  AN_FOCUS.forEach(f => { A.corr[f] = anCorrelations(rows, f); });
  A.regularity   = anRegularity(rows);
  A.rebound      = anRebound(rows);
  A.nap          = anNapEffect(rows);
  A.bedThreshold = anBedThreshold(rows);
  A.awakeGroups  = anAwakeGroups(rows);
  A.recent       = anRecentTrend(rows, fromYMD);
  A.insights     = anInsights(A);
  return A;
}

// ── 描画 ───────────────────────────────────────────────────
function initAnalysis() {
  try { AnState.period = Storage.getSettings().analysisPeriod || 'all'; } catch { /* default */ }

  document.querySelectorAll('#an-period .chart-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      AnState.period = btn.dataset.period;
      AnState.pair = null;
      Storage.setSetting('analysisPeriod', AnState.period);
      renderAnalysis();
    });
  });

  const chips = (id, keys, stateKey) => {
    const el = document.getElementById(id);
    el.innerHTML = keys.map(k => `<button class="chart-type-tab" data-key="${k}">${AN_METRIC_SHORT[k] || AN_VARS[k].label}</button>`).join('');
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-key]');
      if (!b) return;
      AnState[stateKey] = b.dataset.key;
      if (stateKey === 'focus') AnState.pair = null;
      renderAnalysis(false);
    });
  };
  chips('an-wd-metric', AN_METRICS, 'wdMetric');
  chips('an-mo-metric', AN_METRICS, 'moMetric');
  chips('an-corr-focus', AN_FOCUS, 'focus');

  document.getElementById('an-corr-list').addEventListener('click', e => {
    const b = e.target.closest('[data-key]');
    if (!b) return;
    AnState.pair = b.dataset.key;
    renderAnalysis(false);
  });

  document.getElementById('an-ai-btn').addEventListener('click', runAiReview);
}

// recompute=false のときは直近の集計を使い回して表示だけ切り替える
function renderAnalysis(recompute = true) {
  if (recompute || !AnState.data || AnState.data.period !== AnState.period) {
    AnState.data = anAnalyze(AnState.period);
  }
  const A = AnState.data;

  document.querySelectorAll('#an-period .chart-tab').forEach(b => b.classList.toggle('active', b.dataset.period === AnState.period));
  const syncChips = (id, val) => document.querySelectorAll(`#${id} [data-key]`).forEach(b => b.classList.toggle('active', b.dataset.key === val));
  syncChips('an-wd-metric', AnState.wdMetric);
  syncChips('an-mo-metric', AnState.moMetric);
  syncChips('an-corr-focus', AnState.focus);

  document.getElementById('an-count').textContent = `${A.rows.length}件`;
  document.getElementById('an-empty').style.display = A.enough ? 'none' : '';
  document.getElementById('an-body').style.display  = A.enough ? '' : 'none';
  if (!A.enough) return;

  anRenderInsights(A);
  anRenderRecent(A);
  anRenderAiCached();
  anRenderWeekday(A);
  anRenderMonthly(A);
  anRenderCorrelation(A);
  anRenderHabits(A);
}

function anRenderInsights(A) {
  const el = document.getElementById('an-insights');
  el.innerHTML = A.insights.length
    ? A.insights.map(i => `<div class="an-insight"><span class="an-insight-icon">${i.icon}</span><span>${escapeHtml(i.text)}</span></div>`).join('')
    : '<div class="an-note">目立った傾向はまだ見つかりません。データが増えると見えてくることがあります。</div>';
}

function anRenderRecent(A) {
  const R = A.recent;
  const cap = document.getElementById('an-recent-cap');
  const changes = document.getElementById('an-recent-changes');
  const table = document.getElementById('an-recent-table');
  const note = document.getElementById('an-recent-note');
  const md = ymd => { const [, m, d] = ymd.split('-').map(Number); return `${m}/${d}`; };

  if (!R) { cap.textContent = ''; changes.innerHTML = ''; table.innerHTML = ''; note.textContent = ''; return; }
  cap.innerHTML = `直近 <b>${R.recentDays}日</b>（${md(R.recentFrom)}〜${md(R.recentTo)}・${R.nRecent}件）を、この期間全体（${R.nAll}件）の平均と比べています。`;
  if (!R.enough) {
    changes.innerHTML = '';
    table.innerHTML = '';
    note.textContent = `比較には直近とそれ以前の両方に${AN_MIN_GROUP_N}件以上のデータが必要です。`;
    return;
  }

  // 目立つ変化を文章で
  const lines = R.items.filter(it => it.notable).sort((a, b) => Math.abs(b.t) - Math.abs(a.t))
    .map(it => ({ text: anRecentSentence(it), tag: it.change }));
  if (R.regularity?.notable) {
    const up = R.regularity.recent > R.regularity.period;
    lines.push({ text: `就寝時刻のばらつきが${up ? '大きく' : '小さく'}なっている（±${R.regularity.period}分 → ±${R.regularity.recent}分）`, tag: up ? 'リズムが乱れ気味' : 'リズムが安定' });
  }
  if (R.nap?.notable) {
    const up = R.nap.recent > R.nap.period;
    lines.push({ text: `仮眠する日が${up ? '増えて' : '減って'}いる（${R.nap.period}% → ${R.nap.recent}%）`, tag: '' });
  }
  changes.innerHTML = lines.length
    ? lines.map(l => `<div class="an-insight"><span class="an-insight-icon">📈</span><span>最近は${escapeHtml(l.text)}${l.tag ? `<span class="an-weak-tag">${l.tag}</span>` : ''}</span></div>`).join('')
    : '<div class="an-note" style="margin-top:0">期間全体と比べて、目立った変化はありません。</div>';

  // 全項目の比較表
  const rows = R.items.map(it => {
    const cls = it.notable ? 'an-strong' : '';
    return `<tr><th>${AN_VARS[it.key].label}</th><td>${anFmt(it.key, it.period)}</td><td>${anFmt(it.key, it.recent)}</td>` +
      `<td class="${cls}">${anFmtDev(it.key, it.diff)}</td><td class="an-recent-tag">${AN_CHANGE_SHORT[it.change] || ''}</td></tr>`;
  });
  if (R.regularity) {
    const d = R.regularity.recent - R.regularity.period;
    rows.push(`<tr><th>就寝のばらつき</th><td>±${R.regularity.period}分</td><td>±${R.regularity.recent}分</td>` +
      `<td class="${R.regularity.notable ? 'an-strong' : ''}">${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)}分</td><td></td></tr>`);
  }
  if (R.nap) {
    const d = R.nap.recent - R.nap.period;
    rows.push(`<tr><th>仮眠した日</th><td>${R.nap.period}%</td><td>${R.nap.recent}%</td>` +
      `<td class="${R.nap.notable ? 'an-strong' : ''}">${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)}pt</td><td></td></tr>`);
  }
  table.innerHTML = `<thead><tr><th></th><th>期間全体</th><th>直近</th><th>差</th><th>変化</th></tr></thead><tbody>${rows.join('')}</tbody>`;
  note.textContent = '「はっきりした変化」「やや変化」は、直近とそれ以前のばらつきを考慮して、偶然では出にくい差かどうかを目安で判定しています。';
}

// 平均との差の棒グラフ（曜日・月で共通）
function anRenderDevChart(canvasId, key, groups, overall, labels) {
  Charts.destroy(canvasId);
  const ctx = Charts.getCtx(canvasId);
  if (!ctx || typeof Chart === 'undefined') return;
  const vals = groups.map(g => g.n >= AN_MIN_GROUP_N ? anDevValue(key, g.dev) : null);
  const unit = anDevUnit(key);
  Charts._instances[canvasId] = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        data: vals,
        backgroundColor: vals.map(v => hexAlpha(v != null && v < 0 ? C.cyan : C.accent, 0.7)),
        borderColor: vals.map(v => v != null && v < 0 ? C.cyan : C.accent),
        borderWidth: 1.5,
        borderRadius: 5,
        borderSkipped: false,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 300 },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: items => {
              const g = groups[items[0].dataIndex];
              return g.year ? `${g.year}年${g.label}` : `${g.label}${canvasId === 'an-wd-chart' ? '曜の夜' : ''}`;
            },
            label: c => {
              const g = groups[c.dataIndex];
              if (g.n < AN_MIN_GROUP_N) return ` データ不足（${g.n}件）`;
              return ` ${anFmt(key, g.mean)}（平均${anFmtDev(key, g.dev)}）・${g.n}件`;
            },
          },
        },
      },
      scales: {
        x: { grid: baseGridOpts(), ticks: baseTickOpts() },
        y: {
          grid: { color: c => c.tick.value === 0 ? 'rgba(255,255,255,0.25)' : C.grid },
          ticks: { ...baseTickOpts(), callback: v => `${v > 0 ? '+' : ''}${v}${unit}` },
          suggestedMin: unit === '回' ? -0.5 : unit === '点' ? -5 : -30,
          suggestedMax: unit === '回' ? 0.5 : unit === '点' ? 5 : 30,
        },
      },
    },
  });
}

function anCapText(key, overall) {
  const kind = AN_VARS[key].kind;
  const word = kind === 'time' ? '遅い/早い' : kind === 'count' ? '多い/少ない' : kind === 'score' ? '高い/低い' : '長い/短い';
  return `全体平均 <b>${anFmt(key, overall)}</b> との差（上が${word.split('/')[0]}、下が${word.split('/')[1]}）`;
}

function anRenderWeekday(A) {
  const key = AnState.wdMetric;
  const W = A.weekdayAll[key];
  document.getElementById('an-wd-cap').innerHTML = anCapText(key, W.overall);
  anRenderDevChart('an-wd-chart', key, W.groups, W.overall,
    W.groups.map(g => g.n >= AN_MIN_GROUP_N ? g.label : `${g.label}*`));

  const rowsHtml = A.weekVsWeekend.map(x => {
    const lbl = AN_VARS[x.key].label;
    const diff = x.diff == null ? '--' : anFmtDev(x.key, x.diff);
    const strong = x.diff != null && Math.abs(anDevValue(x.key, x.diff)) >= ({ time: 30, min: 30, score: 5, count: 0.5 }[AN_VARS[x.key].kind]);
    return `<tr><th>${lbl}</th><td>${anFmt(x.key, x.weekday)}</td><td>${anFmt(x.key, x.weekend)}</td><td class="${strong ? 'an-strong' : ''}">${diff}</td></tr>`;
  }).join('');
  const n = A.weekVsWeekend[0];
  document.getElementById('an-wk-table').innerHTML =
    `<thead><tr><th></th><th>平日<small>（${n.nWd}件）</small></th><th>週末<small>（${n.nWe}件）</small></th><th>差</th></tr></thead><tbody>${rowsHtml}</tbody>`;
}

function anRenderMonthly(A) {
  const key = AnState.moMetric;
  const M = A.monthAll[key];
  const enoughMonths = M.groups.filter(g => g.n >= AN_MIN_GROUP_N).length >= 2;
  document.getElementById('an-mo-cap').innerHTML = enoughMonths ? anCapText(key, M.overall) : '';
  document.getElementById('an-mo-chart-wrap').style.display = enoughMonths ? '' : 'none';
  document.getElementById('an-mo-note').textContent = enoughMonths
    ? '季節: 春=3〜5月 / 夏=6〜8月 / 秋=9〜11月 / 冬=12〜2月'
    : '月ごとの比較には2か月以上のデータが必要です。期間を広げてください。';
  if (enoughMonths) {
    anRenderDevChart('an-mo-chart', key, M.groups, M.overall,
      M.groups.map((g, i) => (i === 0 || g.label === '1月') ? `${String(g.year).slice(2)}/${g.label}` : g.label));
  } else {
    Charts.destroy('an-mo-chart');
  }

  const S = A.seasonAll[key];
  document.getElementById('an-seasons').innerHTML = S.groups.map(s => {
    const ok = s.n >= AN_MIN_SEASON_N;
    return `<div class="an-season ${ok ? '' : 'is-empty'}">
      <div class="an-season-name">${s.icon} ${s.label}</div>
      <div class="an-season-val">${ok ? anFmt(key, s.mean) : '--'}</div>
      <div class="an-season-sub">${ok ? anFmtDev(key, s.dev) + '・' : ''}${s.n}件${ok ? '' : '（不足）'}</div>
    </div>`;
  }).join('');
}

function anRenderCorrelation(A) {
  const focus = AnState.focus;
  const list = A.corr[focus];
  const el = document.getElementById('an-corr-list');
  if (!list.length) {
    el.innerHTML = `<div class="an-note">相関を出すには${AN_MIN_CORR_N}件以上のデータが必要です。</div>`;
    Charts.destroy('an-sc-chart');
    document.getElementById('an-sc-cap').textContent = '';
    return;
  }
  if (!AnState.pair || !list.some(c => c.key === AnState.pair)) AnState.pair = list[0].key;

  el.innerHTML = `<div class="an-corr-head">「${AN_VARS[focus].label}」と連動しているもの（タップで散布図）</div>` +
    list.map(c => {
      const w = Math.min(100, Math.abs(c.r) * 100);
      const pos = c.r >= 0;
      return `<button class="an-corr-row ${c.key === AnState.pair ? 'active' : ''} ${c.significant ? '' : 'is-weak'}" data-key="${c.key}">
        <span class="an-corr-name">${AN_VARS[c.key].label}</span>
        <span class="an-corr-bar"><span class="an-corr-fill ${pos ? 'pos' : 'neg'}" style="width:${w / 2}%;${pos ? 'left:50%' : `right:50%`}"></span></span>
        <span class="an-corr-r">${pos ? '+' : ''}${c.r.toFixed(2)}</span>
      </button>`;
    }).join('');

  const pc = list.find(c => c.key === AnState.pair);
  const X = AN_VARS[pc.key], Y = AN_VARS[focus];
  const dir = Math.abs(pc.r) < 0.2 ? 'はっきりした関係はなさそう'
    : `${X.label}が${X.up}ほど${Y.label}が${pc.r > 0 ? Y.up : Y.down}傾向`;
  document.getElementById('an-sc-cap').innerHTML =
    `<b>${X.label}</b> × <b>${Y.label}</b>：r=${pc.r > 0 ? '+' : ''}${pc.r.toFixed(2)}（${anStrength(pc.r)}）・${pc.n}件<br>${dir}${pc.significant ? '' : '<span class="an-weak-tag">偶然の可能性あり</span>'}`;
  anRenderScatter(A.rows, pc.key, focus);

  document.getElementById('an-corr-note').innerHTML =
    'r は −1〜+1。+ は「一緒に増える」、− は「片方が増えると片方が減る」。0.4 以上で目に見える関係です。相関は因果関係を意味しません。グレーの項目は件数に対して弱く、偶然の可能性があります。' +
    (A.useHuawei ? '' : '<br>※ Huawei のスコアが少ないため、スコアはアプリ内計算値（睡眠時間・ステージから算出）を使っています。睡眠時間やステージとの相関は高めに出ます。');
}

function anRenderScatter(rows, xKey, yKey) {
  const id = 'an-sc-chart';
  Charts.destroy(id);
  const ctx = Charts.getCtx(id);
  if (!ctx || typeof Chart === 'undefined') return;

  const pts = rows.filter(r => anIsNum(r[xKey]) && anIsNum(r[yKey])).map(r => ({ x: r[xKey], y: r[yKey], date: r.date }));
  // 回帰直線
  const mx = anMean(pts.map(p => p.x)), my = anMean(pts.map(p => p.y));
  let sxy = 0, sxx = 0;
  pts.forEach(p => { sxy += (p.x - mx) * (p.y - my); sxx += (p.x - mx) ** 2; });
  const slope = sxx ? sxy / sxx : 0;
  const xs = pts.map(p => p.x);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const line = [{ x: x0, y: my + slope * (x0 - mx) }, { x: x1, y: my + slope * (x1 - mx) }];

  const tick = key => v => {
    const kind = AN_VARS[key].kind;
    if (kind === 'time')  return anHHMM(v);
    if (kind === 'min')   return `${Math.round(v / 6) / 10}h`;
    if (kind === 'score') return `${v}点`;
    return `${v}回`;
  };

  Charts._instances[id] = new Chart(ctx, {
    type: 'scatter',
    data: {
      datasets: [
        { data: pts, backgroundColor: hexAlpha(C.accentL, 0.6), borderColor: C.accentL, pointRadius: 4, pointHoverRadius: 6 },
        { type: 'line', data: line, borderColor: C.yellow, borderWidth: 1.5, borderDash: [6, 3], pointRadius: 0, _isAvg: true },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 300 },
      interaction: { mode: 'nearest', intersect: true },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: items => formatDate(items[0].raw.date),
            label: c => ` ${AN_VARS[xKey].label} ${anFmt(xKey, c.raw.x)} / ${AN_VARS[yKey].label} ${anFmt(yKey, c.raw.y)}`,
          },
        },
      },
      scales: {
        x: { grid: baseGridOpts(), ticks: { ...baseTickOpts(), callback: tick(xKey) }, title: { display: true, text: AN_VARS[xKey].label } },
        y: { grid: baseGridOpts(), ticks: { ...baseTickOpts(), callback: tick(yKey) }, title: { display: true, text: AN_VARS[yKey].label } },
      },
    },
  });
}

function anRenderHabits(A) {
  const items = [];
  const row = (title, value, sub) => items.push(
    `<div class="an-habit"><div class="an-habit-title">${title}</div><div class="an-habit-val">${value}</div>${sub ? `<div class="an-habit-sub">${sub}</div>` : ''}</div>`);

  const R = A.regularity;
  row('就寝時刻のばらつき', R.bed != null ? `±${R.bed}分 <span class="an-tag">${anRegLabel(R.bed)}</span>` : '--', '標準偏差。30分以内ならとても安定');
  row('起床時刻のばらつき', R.wake != null ? `±${R.wake}分 <span class="an-tag">${anRegLabel(R.wake)}</span>` : '--');
  row('睡眠の中央時刻のばらつき', R.mid != null ? `±${R.mid}分 <span class="an-tag">${anRegLabel(R.mid)}</span>` : '--', '体内時計のずれの目安');

  const rb = A.rebound;
  if (rb?.durDiff != null) {
    row('寝不足（平均−1時間未満）の翌日',
      `睡眠 ${anFmtDev('dur', rb.durDiff)}`,
      [rb.bedDiff != null ? `就寝 ${anFmtDev('bed', rb.bedDiff)}` : '', rb.scoreDiff != null ? `スコア ${anFmtDev('score', rb.scoreDiff)}` : '', `${rb.n}回`].filter(Boolean).join('・') + '（全体平均との差）');
  } else {
    row('寝不足の翌日', '--', `該当が${rb?.n ?? 0}回のため判定できません`);
  }

  const np = A.nap;
  if (np?.bedDiff != null || np?.nightDiff != null) {
    row('仮眠した日の夜',
      `就寝 ${anFmtDev('bed', np.bedDiff)}・夜間睡眠 ${anFmtDev('night', np.nightDiff)}`,
      [np.scoreDiff != null ? `スコア ${anFmtDev('score', np.scoreDiff)}` : '', np.awakeDiff != null ? `覚醒 ${anFmtDev('awake', np.awakeDiff)}` : '', `${np.n}回`].filter(Boolean).join('・') + '（全体平均との差）');
  } else {
    row('仮眠した日の夜', '--', `仮眠の記録が${np?.napDays ?? 0}日のため判定できません`);
  }

  const t = A.bedThreshold;
  if (t) {
    row(`${anHHMM(t.t)}より前に寝た日`, `スコア ${anFmtDev('score', t.diff)}`, `それ以降に寝た日との差（前 ${t.nEarly}件 / 後 ${t.nLate}件）。差が最も大きくなる時刻を自動で選んでいます`);
  }

  const ag = A.awakeGroups;
  if (ag) {
    row(`夜中に${ag.threshold}回以上目覚めた夜`,
      `スコア ${anFmtDev('score', ag.scoreDiff)}`,
      [`就寝 ${anFmtDev('bed', ag.bedDiff)}`, `睡眠 ${anFmtDev('dur', ag.durDiff)}`, ag.deepDiff != null ? `深い睡眠 ${anFmtDev('deep', ag.deepDiff)}` : '', `${ag.nHi}回`].filter(Boolean).join('・') + '（それ以外の夜との差）');
  }

  document.getElementById('an-habits').innerHTML = items.join('');
}

// ── AI 講評 ────────────────────────────────────────────────
const AN_AI_KEY = 'st_ai_review';

function anPeriodLabel(p) {
  return { 30: '直近1か月', 90: '直近3か月', 180: '直近6か月', 365: '直近1年', all: '全期間' }[p] || p;
}

// Gemini に渡す集計（数値のみ。読みやすい単位に整形）
function anBuildAiSummary(A) {
  const fmtGroup = (key, g) => ({ n: g.n, value: anFmt(key, g.mean), diffFromAvg: anFmtDev(key, g.dev) });
  const dates = A.rows.map(r => r.date).sort();
  return {
    period: anPeriodLabel(A.period),
    from: dates[0], to: dates[dates.length - 1], records: A.rows.length,
    scoreSource: A.useHuawei ? 'Huawei Health のスコア' : 'アプリ内計算スコア（睡眠時間・ステージから算出）',
    averages: Object.fromEntries(['bed', 'wake', 'dur', 'deep', 'rem', 'score', 'awake'].map(k => [AN_VARS[k].label, anFmt(k, anMean(A.rows.map(r => r[k])))])),
    weekdayNote: '曜日は「その夜」の曜日（金=金曜の夜〜土曜の朝）',
    byWeekdayNight: AN_DOW_ORDER.map(d => {
      const o = { night: AN_DOW[d] + '曜の夜' };
      ['bed', 'wake', 'dur', 'score', 'awake'].forEach(k => {
        const g = A.weekdayAll[k]?.groups.find(x => x.id === d) ||
          anWeekday(A.rows, k).groups.find(x => x.id === d);
        o[AN_VARS[k].label] = fmtGroup(k, g);
      });
      return o;
    }),
    weekdayVsWeekend: A.weekVsWeekend.map(x => ({ item: AN_VARS[x.key].label, weekdayNights: anFmt(x.key, x.weekday), weekendNights: anFmt(x.key, x.weekend), diff: x.diff != null ? anFmtDev(x.key, x.diff) : null })),
    byMonth: A.monthAll.dur.groups.map(g => ({
      month: `${g.year}-${g.label}`, n: g.n,
      睡眠時間: anFmt('dur', g.mean),
      就寝: anFmt('bed', A.monthAll.bed.groups.find(x => x.id === g.id)?.mean),
      スコア: anFmt('score', A.monthAll.score.groups.find(x => x.id === g.id)?.mean),
    })),
    bySeason: A.seasonAll.dur.groups.map(s => ({ season: s.label, n: s.n, 睡眠時間: anFmt('dur', s.mean), 就寝: anFmt('bed', A.seasonAll.bed.groups.find(x => x.id === s.id)?.mean) })),
    correlations: Object.fromEntries(['score', 'wake', 'awake', 'bed'].map(f => [AN_VARS[f].label,
      A.corr[f].slice(0, 5).map(c => ({ with: AN_VARS[c.key].label, r: +c.r.toFixed(2), n: c.n, significant: c.significant }))])),
    regularitySdMinutes: { 就寝: A.regularity.bed, 起床: A.regularity.wake, 中央時刻: A.regularity.mid },
    afterShortNight: A.rebound?.durDiff != null ? { n: A.rebound.n, sleepDiff: anFmtDev('dur', A.rebound.durDiff), scoreDiff: A.rebound.scoreDiff != null ? anFmtDev('score', A.rebound.scoreDiff) : null } : null,
    nightAfterNap: A.nap?.bedDiff != null ? { n: A.nap.n, bedDiff: anFmtDev('bed', A.nap.bedDiff), nightSleepDiff: anFmtDev('night', A.nap.nightDiff), scoreDiff: A.nap.scoreDiff != null ? anFmtDev('score', A.nap.scoreDiff) : null } : null,
    bedtimeThreshold: A.bedThreshold ? { before: anHHMM(A.bedThreshold.t), scoreDiff: anFmtDev('score', A.bedThreshold.diff), nBefore: A.bedThreshold.nEarly, nAfter: A.bedThreshold.nLate } : null,
    manyAwakenings: A.awakeGroups ? { threshold: `${A.awakeGroups.threshold}回以上`, n: A.awakeGroups.nHi, scoreDiff: anFmtDev('score', A.awakeGroups.scoreDiff), bedDiff: anFmtDev('bed', A.awakeGroups.bedDiff) } : null,
    recentTrend: A.recent?.enough ? {
      window: `直近${A.recent.recentDays}日（${A.recent.recentFrom}〜${A.recent.recentTo}・${A.recent.nRecent}件）と期間全体の比較`,
      items: A.recent.items.map(it => ({ item: AN_VARS[it.key].label, period: anFmt(it.key, it.period), recent: anFmt(it.key, it.recent), diff: anFmtDev(it.key, it.diff), change: it.change })),
      bedtimeSdMinutes: A.recent.regularity ? { period: A.recent.regularity.period, recent: A.recent.regularity.recent } : null,
      napDayPercent: A.recent.nap ? { period: A.recent.nap.period, recent: A.recent.nap.recent } : null,
    } : null,
    appInsights: A.insights.map(i => i.text),
  };
}

// 期間ごとに最新の講評を1つずつ保存 { [period]: { n, at, text } }
function anLoadAi(period) {
  try { return JSON.parse(localStorage.getItem(AN_AI_KEY) || '{}')[period] || null; } catch { return null; }
}
function anSaveAi(period, entry) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem(AN_AI_KEY) || '{}') || {}; } catch { /* reset */ }
  all[period] = entry;
  localStorage.setItem(AN_AI_KEY, JSON.stringify(all));
}

function anRenderAiText(text) {
  const lines = text.split('\n').map(l => l.replace(/\*\*/g, '').trim()).filter(Boolean);
  return lines.map(l => {
    const m = l.match(/^(?:[・\-*•]|\d+[.)])\s*(.*)$/);
    return m ? `<div class="an-ai-item">${escapeHtml(m[1])}</div>` : `<p>${escapeHtml(l)}</p>`;
  }).join('');
}

function anRenderAiCached() {
  const out = document.getElementById('an-ai-out');
  const meta = document.getElementById('an-ai-meta');
  const btn = document.getElementById('an-ai-btn');
  if (btn.dataset.busy) return;
  const saved = anLoadAi(AnState.period);
  const A = AnState.data;
  if (saved) {
    out.innerHTML = anRenderAiText(saved.text);
    const at = new Date(saved.at);
    const stale = saved.n !== A.rows.length ? '（その後データが増減しています）' : '';
    meta.textContent = `${at.getMonth() + 1}/${at.getDate()} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')} 作成・${saved.n}件時点${stale}`;
    btn.textContent = '講評を作り直す';
  } else {
    out.innerHTML = '';
    meta.textContent = '上の集計結果（数値のみ・画像なし）を Gemini に送り、傾向と改善のヒントを書いてもらいます。';
    btn.textContent = `「${anPeriodLabel(AnState.period)}」の講評を作成`;
  }
}

async function runAiReview() {
  const A = AnState.data;
  if (!A?.enough) return;
  if (!Storage.getApiKey()) { showToast('先にGemini APIキーを設定してください', 'error'); showPage('settings'); return; }
  const btn = document.getElementById('an-ai-btn');
  const meta = document.getElementById('an-ai-meta');
  btn.disabled = true;
  btn.dataset.busy = '1';
  btn.textContent = '講評を作成中…';
  meta.textContent = '';
  const period = AnState.period;
  try {
    const text = await Gemini.reviewSleepStats(anBuildAiSummary(A), msg => { meta.textContent = msg; });
    anSaveAi(period, { n: A.rows.length, at: new Date().toISOString(), text });
    showToast('講評を作成しました', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    delete btn.dataset.busy;
    anRenderAiCached();
  }
}
