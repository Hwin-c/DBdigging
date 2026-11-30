/**
 * 중계 함수 로컬 테스트. 실행(저장소 루트): npx tsx proxy/test.mjs
 * - 키는 루트 .env.local(git 제외)에서 읽어 환경 변수로만 넘긴다. 키 값은 출력하지 않는다 (scripts/_env.mjs)
 * - 두 함수를 웹 표준 Request로 직접 호출한다 (Vercel에 올리지 않음)
 */
import { loadEnv, redact } from "../scripts/_env.mjs";

const keys = loadEnv(["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "GENIUS_ACCESS_TOKEN"]);
Object.assign(process.env, keys);
const { GET: search, OPTIONS: searchOptions } = await import("./api/search.ts");
const { GET: credits } = await import("./api/credits.ts");

const log = (...a) => console.log(redact(a.join(" "), keys));
const PROD = "https://db-digging.web.app";
let failed = 0;
const check = (name, ok) => {
  if (!ok) failed++;
  log(`${ok ? "통과" : "실패"}  ${name}`);
};
const call = (fn, path, { origin = PROD, ip = "10.0.0.1", lang, method = "GET" } = {}) =>
  fn(
    new Request(`https://proxy.local${path}`, {
      method,
      headers: { ...(origin ? { Origin: origin } : {}), "x-forwarded-for": ip, ...(lang ? { "Accept-Language": lang } : {}) },
    }),
  );

const SONGS = [
  ["밤편지", "IU"],
  ["LA chA TA", "f(x)"],
  ["Love Is Lonely", "NMIXX"],
  ["아이와 나의 바다", "IU"],
  ["Supernova", "aespa"],
];

/* ── 검색 상위 3건 ── */
log("## /api/search (match=artist)");
for (const [t, a] of SONGS) {
  const res = await call(search, `/api/search?q=${encodeURIComponent(`${t} ${a}`)}&limit=10&match=artist`);
  const j = await res.json();
  log(`\n${t} / ${a} — ${res.status}, ${j.items?.length ?? 0}건, Cache-Control: ${res.headers.get("cache-control")}`);
  for (const it of (j.items ?? []).slice(0, 3))
    log(`  - ${it.name} | ${it.artists.map((x) => x.name).join(", ")} | ${it.album.name} | ${it.album.release_date} | ${it.isrc} | ${Math.round(it.duration_ms / 1000)}초 | 표지 ${it.album.image ? "있음" : "없음"}`);
}

/* ── Accept-Language: ko ── */
log("\n## Accept-Language 비교 (1위 곡명)");
for (const [t, a] of [["밤편지", "IU"], ["아이와 나의 바다", "IU"]]) {
  const q = encodeURIComponent(`${t} ${a}`);
  const none = (await (await call(search, `/api/search?q=${q}&limit=3`)).json()).items?.[0];
  const ko = (await (await call(search, `/api/search?q=${q}&limit=3`, { lang: "ko" })).json()).items?.[0];
  const koParam = (await (await call(search, `/api/search?q=${q}&limit=3&lang=ko`)).json()).items?.[0];
  log(`${t}: 헤더 없음 "${none?.name}" (${none?.album.name}) / Accept-Language: ko "${ko?.name}" (${ko?.album.name}) / lang=ko "${koParam?.name}"`);
}

/* ── match=artist 효과 ── */
const raw = (await (await call(search, `/api/search?q=${encodeURIComponent("Love Is Lonely NMIXX")}&limit=10`)).json()).items ?? [];
const sorted = (await (await call(search, `/api/search?q=${encodeURIComponent("Love Is Lonely NMIXX")}&limit=10&match=artist`)).json()).items ?? [];
log(`\nmatch=artist (Love Is Lonely NMIXX): 정렬 전 ${raw.slice(0, 3).map((x) => x.artists[0]?.name).join(", ")} → 정렬 후 ${sorted.slice(0, 3).map((x) => x.artists[0]?.name).join(", ")}`);

/* ── 크레딧 ── */
log("\n## /api/credits 역할별 인원");
log("| 곡 | Genius 곡 | 작곡 | 작사 | 작사·작곡 | 편곡 | 프로듀서 |");
log("|---|---|---|---|---|---|---|");
const ROLES = ["작곡", "작사", "작사·작곡", "편곡", "프로듀서"];
let lil = null;
for (const [t, a] of SONGS) {
  const res = await call(credits, `/api/credits?title=${encodeURIComponent(t)}&artist=${encodeURIComponent(a)}`);
  const j = await res.json();
  const keysDeep = JSON.stringify(j);
  check(`${t}: 가사·설명 필드 없음`, !/"(lyrics|description|embed_content)"/.test(keysDeep));
  if (!j.found) {
    log(`| ${t} – ${a} | 없음 (${res.status}) | | | | | |`);
    continue;
  }
  if (t === "Love Is Lonely") lil = j;
  const n = (r) => j.people.filter((p) => p.roles.includes(r)).length;
  log(`| ${t} – ${a} | ${j.genius.id} | ${ROLES.map(n).join(" | ")} |`);
}

/* ── isrc 보조: 한글 제목이 Genius에서 안 맞을 때 Spotify 영문 제목으로 ── */
{
  const res = await call(credits, `/api/credits?title=${encodeURIComponent("아이와 나의 바다")}&artist=IU&isrc=KRA382102084`);
  const j = await res.json();
  log(`\nisrc 보조 (아이와 나의 바다 + KRA382102084): ${j.found ? `찾음 ${j.genius.title} (${j.people.length}명)` : "없음"}`);
}

/* ── Love Is Lonely: Spotify 앱 크레딧과 비교 ── */
if (lil) {
  const by = (r) => lil.people.filter((p) => p.roles.includes(r)).map((p) => p.name);
  log(`\nLove Is Lonely: 작사 ${by("작사").length} (${by("작사").join(", ")})`);
  log(`                작곡 ${by("작곡").length} (${by("작곡").join(", ")})`);
  log(`                편곡 ${by("편곡").length} (${by("편곡").join(", ")})`);
  check("Love Is Lonely 작사 4·작곡 4·편곡 3", by("작사").length === 4 && by("작곡").length === 4 && by("편곡").length === 3);
}

/* ── CORS ── */
log("\n## CORS");
for (const o of [PROD, "https://db-digging--mvp-dmq0dy9t.web.app", "http://localhost:3000"]) {
  const res = await call(searchOptions, "/api/search?q=x", { origin: o, method: "OPTIONS" });
  check(`허용 ${o}: 사전 요청 ${res.status}, Allow-Origin ${res.headers.get("access-control-allow-origin") === o ? "일치" : "다름"}`, res.status === 204);
}
{
  const res = await call(search, `/api/search?q=${encodeURIComponent("Supernova aespa")}&limit=1`, { origin: "http://localhost:3000" });
  check(`허용 http://localhost:3000: GET ${res.status}`, res.status === 200);
}
for (const o of ["https://evil.example", "https://db-digging.web.app.evil.example", "http://localhost:3001", null]) {
  const res = await call(search, "/api/search?q=x", { origin: o });
  check(`거부 ${o ?? "(Origin 없음)"}: ${res.status}, Allow-Origin 헤더 ${res.headers.get("access-control-allow-origin") ? "있음" : "없음"}`, res.status === 403);
}

/* ── 요청 제한 (외부 호출 없이: q 없이 61번) ── */
{
  let last = 0;
  let retry = null;
  for (let i = 0; i < 61; i++) {
    const res = await call(search, "/api/search", { ip: "10.9.9.9" });
    last = res.status;
    if (res.status === 429) retry = (await res.json()).retryAfter;
  }
  check(`요청 제한: 같은 IP 61번째 ${last} (retryAfter ${retry}초)`, last === 429);
  const other = await call(search, "/api/search", { ip: "10.9.9.10" });
  check(`다른 IP는 영향 없음: ${other.status}`, other.status === 400);
}

log(`\n${failed ? `실패 ${failed}건` : "모두 통과"}`);
process.exit(failed ? 1 : 0);
