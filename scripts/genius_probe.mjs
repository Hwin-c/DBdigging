/**
 * Genius 크레딧 연동 가능성 확인 (0단계). 실행: node scripts/genius_probe.mjs
 * - 표본 30곡: Apple Music 한국 인기곡 RSS 상위 15곡 + 색인(public/idx/v1) 무작위 15곡(고정 시드)
 * - 곡마다 Genius 검색 → 제목·가수가 맞는 곡 선택(없으면 '없음') → /songs/{id}의 writer_artists, producer_artists, custom_performances
 * - MusicBrainz 핵심 크레딧(작곡·작사·편곡·프로듀서) 인원과 비교: 색인 곡은 색인, RSS 곡은 MusicBrainz API (1.1초 간격)
 * - Love Is Lonely(NMIXX)는 Spotify 앱 크레딧과 따로 비교
 * 키는 .env.local(git 제외)에서 읽고 출력하지 않는다. 가사 본문은 받거나 쓰지 않는다 (Genius 비상업 이용).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, redact, sleep, UA } from "./_env.mjs";

const env = loadEnv(["GENIUS_ACCESS_TOKEN"]);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const IDX = join(ROOT, "public", "idx", "v1");
const RSS = "https://rss.marketingtools.apple.com/api/v2/kr/music/most-played/25/songs.json";
const SEED = 20261130;
const log = (...a) => console.log(redact(a.join(" "), env));

const stats = { genius: 0, mb: 0, fail: {} };
const fail = (k) => (stats.fail[k] = (stats.fail[k] ?? 0) + 1);

/* ───────── 공통 ───────── */

const norm = (s) => (s ?? "").toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");
/** 괄호 안 별칭도 비교 후보로: "밤편지 (Through the Night)" → [전체, 밤편지, Through the Night] */
const titleKeys = (t) => {
  const out = new Set([norm(t)]);
  const m = (t ?? "").match(/^(.*?)\s*[([（]\s*([^)\]）]+?)\s*[)\]）]\s*$/);
  if (m) {
    out.add(norm(m[1]));
    out.add(norm(m[2]));
  }
  out.delete("");
  return out;
};
const overlapTitle = (a, b) => [...titleKeys(a)].some((x) => titleKeys(b).has(x));
/** 사람 이름 비교: "최보라 (Choi Bo Ra)"는 두 표기 모두, "Ryan S. Jhun"과 "RYAN JHUN"은 단어 포함으로 같게 본다 */
const nameKeys = (n) => [...titleKeys(n)];
const words = (n) => (n ?? "").toLowerCase().normalize("NFKC").split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
function sameName(a, b) {
  const ka = nameKeys(a);
  const kb = new Set(nameKeys(b));
  if (ka.some((k) => kb.has(k))) return true;
  const parts = (n) => {
    const m = (n ?? "").match(/^(.*?)\s*[(（]\s*([^)）]+?)\s*[)）]\s*$/);
    return m ? [m[1], m[2]] : [n];
  };
  for (const x of parts(a))
    for (const y of parts(b)) {
      const wx = words(x);
      const wy = new Set(words(y));
      const wy2 = words(y);
      const wx2 = new Set(wx);
      if (wx.length >= 2 && wy2.length >= 2 && (wx.every((w) => wy.has(w)) || wy2.every((w) => wx2.has(w)))) return true;
    }
  return false;
}

const overlapArtist = (a, b) => {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
};

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ───────── MusicBrainz (RSS 곡) ───────── */

let lastMb = 0;
async function mb(path, params) {
  const url = `https://musicbrainz.org/ws/2/${path}?${new URLSearchParams({ ...params, fmt: "json" })}`;
  for (const backoff of [0, 2000, 4000]) {
    if (backoff) await sleep(backoff);
    const wait = lastMb + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    stats.mb++;
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
    lastMb = Date.now();
    if (res.status === 503) continue;
    if (!res.ok) {
      fail(`mb ${res.status}`);
      return null;
    }
    return res.json();
  }
  fail("mb 503");
  return null;
}

const CORE = { composer: "작곡", lyricist: "작사", writer: "작사·작곡", arranger: "편곡", producer: "프로듀서" };

/** RSS 제목에서 피처링 괄호를 뗀다: "삐그덕 (feat. 아이유)" → "삐그덕" */
const plainTitle = (t) => t.replace(/\s*[([]\s*(feat|ft|with)\.?\s[^)\]]*[)\]]/gi, "").trim();

/**
 * 녹음 찾기 → 녹음·작품의 핵심 크레딧 이름.
 * 앱 검색과 같이 가수를 이름·별칭으로 먼저 찾고(한글 표기 "아일릿" → ILLIT) arid로 녹음을 찾는다. 발매 수가 많은 녹음(원곡)을 고른다
 */
async function mbCredits(title, artist) {
  const a = artist.split(/\s*(?:&|,| x | feat\.? )\s*/i)[0].replace(/"/g, "");
  const as = await mb("artist", { query: `artist:"${a}" OR alias:"${a}"`, limit: "3" });
  const art = (as?.artists ?? []).find((x) => x.score >= 90);
  const t = plainTitle(title).replace(/"/g, "");
  const q = art ? `arid:${art.id} AND recording:"${t}"` : `recording:"${t}" AND artist:"${a}"`;
  const s = await mb("recording", { query: q, limit: "10" });
  const hit =
    (s?.recordings ?? [])
      .filter((r) => !r.video)
      .sort((x, y) => (y.releases?.length ?? 0) - (x.releases?.length ?? 0))[0] ?? null;
  if (!hit) return { found: false, names: [] };
  const r = await mb(`recording/${hit.id}`, { inc: "artist-rels+work-rels+work-level-rels" });
  const names = new Set();
  const take = (rels) => {
    for (const rel of rels ?? []) {
      if (rel["target-type"] !== "artist" || !rel.artist) continue;
      const role = CORE[rel.type] ?? (rel["attribute-values"]?.task?.toLowerCase() === "producer" ? "프로듀서" : null);
      if (role) names.add(rel.artist.name);
    }
  };
  take(r?.relations);
  for (const rel of r?.relations ?? []) if (rel.work) take(rel.work.relations);
  return { found: true, id: hit.id, names: [...names] };
}

/* ───────── 색인 (무작위 곡) ───────── */

function loadShard(kind, id, n) {
  const f = join(IDX, kind, `${id.slice(0, n)}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
}

function idxSample(n) {
  const rnd = mulberry32(SEED);
  const shards = readdirSync(join(IDX, "w")).sort();
  const out = [];
  const used = new Set();
  while (out.length < n) {
    const sh = shards[Math.floor(rnd() * shards.length)];
    if (used.has(sh)) continue;
    used.add(sh);
    const works = JSON.parse(readFileSync(join(IDX, "w", sh), "utf8"));
    const keys = Object.keys(works).sort();
    const key = keys[Math.floor(rnd() * keys.length)];
    const w = works[key];
    if (!w?.r) continue;
    const core = w.c.filter(([, code]) => /[CLWA]/.test(code));
    const names = core.map(([pid]) => loadShard("p", pid, 2)[pid]?.n).filter(Boolean);
    out.push({ src: "색인", title: w.r.t, artist: w.r.a, mbNames: names });
  }
  return out;
}

/* ───────── Genius ───────── */

let lastG = 0;
async function genius(path) {
  const wait = lastG + 250 - Date.now();
  if (wait > 0) await sleep(wait);
  stats.genius++;
  const res = await fetch(`https://api.genius.com${path}`, {
    headers: { Authorization: `Bearer ${env.GENIUS_ACCESS_TOKEN}`, "User-Agent": UA, Accept: "application/json" },
  });
  lastG = Date.now();
  if (!res.ok) {
    fail(`genius ${res.status}`);
    if (res.status === 429) log(`  Genius 429, Retry-After ${res.headers.get("retry-after") ?? "-"}`);
    return null;
  }
  return res.json();
}

/** Genius에서 제목·가수가 맞는 곡 → 크레딧 (이름·라벨만, 가사는 받지 않음) */
async function geniusCredits(title, artist) {
  const s = await genius(`/search?q=${encodeURIComponent(`${title} ${artist}`)}`);
  const hits = (s?.response?.hits ?? []).filter((h) => h.type === "song").map((h) => h.result);
  const hit = hits.find((h) => overlapTitle(h.title, title) && overlapArtist(h.primary_artist?.name ?? h.artist_names, artist));
  if (!hit) return null;
  const d = await genius(`/songs/${hit.id}?text_format=plain`);
  const song = d?.response?.song;
  if (!song) return null;
  const people = new Map(); // 이름 → 라벨들
  const add = (label, arr) => {
    for (const a of arr ?? []) {
      if (!a?.name) continue;
      if (!people.has(a.name)) people.set(a.name, new Set());
      people.get(a.name).add(label);
    }
  };
  add("Writer", song.writer_artists);
  add("Producer", song.producer_artists);
  for (const cp of song.custom_performances ?? []) add(cp.label, cp.artists);
  return { id: song.id, title: song.full_title ?? song.title, people };
}

/** 작곡·작사·편곡·프로듀서에 해당하는 Genius 라벨 (영상 제작·보컬 편곡·총괄 프로듀서는 제외) */
const CREDIT_LABEL = /writer|compos|lyric|arrang|produc|songwrit|작곡|작사|편곡|프로듀/i;
const NOT_CREDIT = /^video\b|vocal arrang|executive produc|produced at/i;
const isCreditLabel = (l) => CREDIT_LABEL.test(l) && !NOT_CREDIT.test(l);
const creditNames = (g) => (g ? [...g.people].filter(([, ls]) => [...ls].some(isCreditLabel)).map(([n]) => n) : []);

/* ───────── 실행 ───────── */

// RSS가 가끔 504(HTML 오류 페이지)를 돌려줘서 5번까지 다시 받는다
let feed = null;
for (let i = 0; i < 5 && !feed; i++) {
  try {
    feed = (await (await fetch(RSS)).json()).feed;
  } catch {
    await sleep(2000);
  }
}
if (!feed) throw new Error("Apple Music RSS를 받지 못했습니다");
const rss = (feed?.results ?? []).slice(0, 15).map((r) => ({ src: "RSS", title: r.name, artist: r.artistName }));
log(`표본: RSS ${rss.length}곡 (${feed?.updated ?? "-"}) + 색인 15곡 (시드 ${SEED})`);
for (const s of rss) {
  const c = await mbCredits(s.title, s.artist);
  s.mbNames = c.names;
  s.mbFound = c.found;
}
const sample = [...rss, ...idxSample(15)];

const rows = [];
for (const s of sample) {
  const g = await geniusCredits(s.title, s.artist);
  const gNames = creditNames(g);
  // 표에는 크레딧 라벨만 (영상·녹음 엔지니어 등은 빼고 몇 종인지만)
  const allLabels = g ? [...new Set([...g.people.values()].flatMap((x) => [...x]))] : [];
  const labels = allLabels.filter(isCreditLabel);
  if (allLabels.length > labels.length) labels.push(`그 밖 ${allLabels.length - labels.length}종`);
  const both = gNames.filter((n) => s.mbNames.some((m) => sameName(m, n)));
  const union = s.mbNames.length + gNames.filter((n) => !s.mbNames.some((m) => sameName(m, n))).length;
  rows.push({ ...s, g, gNames, labels, both, union });
}

log("\n| 곡 | 출처 | MB 인원 | Genius 인원 | Genius 역할 라벨 | 겹치는 이름 |");
log("|---|---|---|---|---|---|");
for (const r of rows) {
  log(
    `| ${r.title} – ${r.artist} | ${r.src} | ${r.mbFound === false ? "녹음 없음" : r.mbNames.length} | ${r.g ? r.gNames.length : "없음"} | ${r.labels.join(", ") || "-"} | ${r.both.join(", ") || "-"} |`,
  );
}

const pct = (n) => `${n}/${rows.length} (${Math.round((n / rows.length) * 100)}%)`;
const mb2 = rows.filter((r) => r.mbNames.length >= 2).length;
const g2 = rows.filter((r) => r.gNames.length >= 2).length;
const u2 = rows.filter((r) => r.union >= 2).length;
const gFound = rows.filter((r) => r.g).length;
log(`\n크레딧 2명 이상: MB만 ${pct(mb2)}, Genius만 ${pct(g2)}, 둘 합침 ${pct(u2)}`);
log(`Genius에서 곡을 찾음: ${pct(gFound)}`);
log(`호출 수: Genius ${stats.genius}회, MusicBrainz ${stats.mb}회 · 실패 응답: ${JSON.stringify(stats.fail)}`);

/* ───────── Love Is Lonely (NMIXX): Spotify 앱 크레딧과 비교 ───────── */

const SPOTIFY_APP = {
  작사: ["Choi Bora", "Chang Seungmin", "YIYIJIN", "Moon Jiyoung"],
  작곡: ["RYAN JHUN", "Mathias Wang", "Nick Hahn", "Fanny Hultman"],
  편곡: ["RYAN JHUN", "Nick Hahn", "junkmail"],
};
const lil = await geniusCredits("Love Is Lonely", "NMIXX");
log(`\n## Love Is Lonely (NMIXX) — Genius ${lil ? `곡 ${lil.id} "${lil.title}"` : "없음"}`);
if (lil) {
  const gNamesAll = [...lil.people.keys()];
  const inGenius = (n) => gNamesAll.find((g) => sameName(g, n));
  const appNames = [...new Set(Object.values(SPOTIFY_APP).flat())];
  const hit = appNames.filter((n) => inGenius(n));
  log(`Genius 인물·라벨: ${[...lil.people].map(([n, ls]) => `${n}(${[...ls].join("/")})`).join(", ")}`);
  for (const [role, names] of Object.entries(SPOTIFY_APP)) {
    const m = names.filter((n) => inGenius(n));
    const miss = names.filter((n) => !inGenius(n));
    log(
      `${role}: Spotify 앱 ${names.length}명 중 Genius에 있음 ${m.length}명 (${m.map((n) => `${n}=${inGenius(n)}`).join(", ") || "-"})` +
        (miss.length ? ` · 못 맞춤: ${miss.join(", ")}` : ""),
    );
  }
  log(`전체: Spotify 앱 ${appNames.length}명 중 ${hit.length}명 일치`);
}
