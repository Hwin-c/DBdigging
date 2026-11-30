/**
 * Spotify 연동 가능성 확인 (0단계). 실행: node scripts/spotify_probe.mjs
 * - Client Credentials 토큰 발급 (성공 여부·만료 시간만 출력)
 * - 곡 검색 (type=track, market=KR, limit=10) 상위 3건: 곡명·가수·앨범·발매일·ISRC·곡 ID
 * - 받은 ISRC로 isrc: 검색 시 같은 곡이 나오는지, MusicBrainz /ws/2/isrc/{isrc}로 녹음이 찾아지는지 (1.1초 간격)
 * - 응답 코드, 429·Retry-After, 요청 수
 * 키는 .env.local(git 제외)에서 읽고 출력하지 않는다.
 */
import { loadEnv, redact, sleep, UA } from "./_env.mjs";

const env = loadEnv(["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"]);
const QUERIES = [
  ["밤편지", "IU"],
  ["LA chA TA", "f(x)"],
  ["Love Is Lonely", "NMIXX"],
  ["아이와 나의 바다", "IU"],
  ["Supernova", "aespa"],
];

const stats = { spotify: 0, mb: 0, codes: {}, retryAfter: [] };
const log = (...a) => console.log(redact(a.join(" "), env));

async function call(url, init = {}, kind = "spotify") {
  stats[kind]++;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, init);
    stats.codes[`${kind} ${res.status}`] = (stats.codes[`${kind} ${res.status}`] ?? 0) + 1;
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after") ?? "1");
      stats.retryAfter.push(ra);
      await sleep(Math.min(ra, 30) * 1000);
      continue;
    }
    return res;
  }
  return null;
}

const tokRes = await call("https://accounts.spotify.com/api/token", {
  method: "POST",
  headers: {
    Authorization: "Basic " + Buffer.from(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`).toString("base64"),
    "Content-Type": "application/x-www-form-urlencoded",
  },
  body: "grant_type=client_credentials",
});
const tok = tokRes?.ok ? await tokRes.json() : null;
log(`토큰: ${tok?.access_token ? "성공" : `실패 (${tokRes?.status})`}${tok?.expires_in ? `, 만료 ${tok.expires_in}초` : ""}`);
if (!tok?.access_token) process.exit(1);
const auth = { headers: { Authorization: `Bearer ${tok.access_token}` } };
env._token = tok.access_token; // 마스킹 대상에도 넣는다

const search = async (q) => {
  const sp = new URLSearchParams({ q, type: "track", market: "KR", limit: "10" });
  const res = await call(`https://api.spotify.com/v1/search?${sp}`, auth);
  if (!res?.ok) return { status: res?.status ?? "none", items: [] };
  return { status: res.status, items: (await res.json()).tracks?.items ?? [] };
};

let lastMb = 0;
/** MusicBrainz: 요청 간격 1.1초 이상, 503이면 2초·4초 뒤 재시도 (앱과 같음) */
const mbIsrc = async (isrc) => {
  let res = null;
  for (const backoff of [0, 2000, 4000]) {
    if (backoff) await sleep(backoff);
    const wait = lastMb + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    res = await call(`https://musicbrainz.org/ws/2/isrc/${isrc}?fmt=json`, { headers: { "User-Agent": UA, Accept: "application/json" } }, "mb");
    lastMb = Date.now();
    if (res?.status !== 503) break;
  }
  if (!res) return { status: "429", recs: [] };
  if (res.status === 404) return { status: 404, recs: [] };
  if (!res.ok) return { status: res.status, recs: [] };
  return { status: res.status, recs: (await res.json()).recordings ?? [] };
};

const rows = [];
for (const [title, artist] of QUERIES) {
  const r = await search(`${title} ${artist}`);
  log(`\n## ${title} / ${artist} — 검색 ${r.status}, ${r.items.length}건`);
  for (const t of r.items.slice(0, 3)) {
    const isrc = t.external_ids?.isrc ?? "";
    let same = "-";
    if (isrc) {
      const back = await search(`isrc:${isrc}`);
      same = back.items.some((x) => x.id === t.id) ? "같은 곡" : back.items.length ? `다른 곡(${back.items[0].name})` : "없음";
    }
    const mb = isrc ? await mbIsrc(isrc) : { status: "-", recs: [] };
    const mbText = mb.recs.length ? `${mb.recs.length}건 (${mb.recs[0].title})` : `없음(${mb.status})`;
    const row = {
      query: `${title} / ${artist}`,
      name: t.name,
      artists: t.artists.map((a) => a.name).join(", "),
      album: t.album?.name,
      date: t.album?.release_date,
      isrc,
      id: t.id,
      isrcSearch: same,
      mb: mbText,
    };
    rows.push(row);
    log(`- ${row.name} | ${row.artists} | ${row.album} | ${row.date} | ISRC ${row.isrc || "-"} | ${row.id} | isrc 검색: ${same} | MB: ${mbText}`);
  }
}

log(`\n요청 수: Spotify ${stats.spotify}회(토큰 포함), MusicBrainz ${stats.mb}회`);
log(`응답 코드: ${JSON.stringify(stats.codes)}`);
log(`429: ${stats.retryAfter.length}회${stats.retryAfter.length ? `, Retry-After ${stats.retryAfter.join(",")}초` : ""}`);
