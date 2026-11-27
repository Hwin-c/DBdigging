#!/usr/bin/env node
/**
 * 시작 화면 "요즘 많이 듣는 곡" 만들기: public/examples.json
 *
 * 1) Apple Music 한국 인기곡 RSS(키 없는 공개 JSON)를 받는다
 *    https://rss.marketingtools.apple.com/api/v2/kr/music/most-played/50/songs.json  (2026-11-27 응답 확인:
 *    feed.updated, feed.results[].{name, artistName, id, releaseDate})
 * 2) 곡마다 MusicBrainz 녹음으로 맞춘다 (요청 간격 1.2초, fmt=json)
 * 3) 크레딧이 있는 곡만 남긴다
 *    - 색인(public/idx/v1)에 작품 크레딧(작곡·작사·편곡)이 2명 이상 있으면 통과
 *    - 색인에 없으면 MusicBrainz 녹음 조회(inc=artist-rels+work-rels+work-level-rels, 같은 1회 호출)로
 *      핵심 크레딧(작곡·작사·편곡·프로듀서) 인물이 2명 이상일 때 통과
 * 4) 인기곡이 6곡이 안 되면 src/components/swipe/examples.ts의 기존 예시 곡으로 채워 6곡을 저장한다.
 *    인기곡에서 온 곡만 popular: true (화면은 이 곡들에만 "요즘 많이 듣는 곡 · 기준 날짜"를 붙인다)
 *
 * 실행: node scripts/build_examples.mjs   (npm run build 전에 한 번. 의존성 없음, Node 18+)
 * 하나라도 실패하면(네트워크·색인 없음·6개 미만) 기존 public/examples.json을 그대로 두고 0으로 끝난다.
 * 화면은 examples.json이 없거나 읽기 실패하면 코드에 있는 예시 곡을 쓴다.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RSS = "https://rss.marketingtools.apple.com/api/v2/kr/music/most-played/25/songs.json";
const OUT = path.join(ROOT, "public", "examples.json");
const IDX_W = path.join(ROOT, "public", "idx", "v1", "w");
const UA = "DBdigging/0.1 (7mida58@gmail.com)";
const WANT = 6;
const GAP_MS = 1200;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
async function mb(pathname, params) {
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const url = `https://musicbrainz.org/ws/2/${pathname}?${new URLSearchParams({ ...params, fmt: "json" })}`;
  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
    if (res.ok) return res.json();
    if (res.status !== 503) throw new Error(`MusicBrainz ${res.status}`);
    await sleep(3000 * (i + 1));
    last = Date.now();
  }
  throw new Error("MusicBrainz 503");
}

const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[([{].*?[)\]}]/g, " ")
    .replace(/\b(feat|ft)\.?\s.*$/i, " ")
    .replace(/[\s\p{P}\p{S}]+/gu, "");

/** MusicBrainz 관계에서 핵심 크레딧(작곡·작사·편곡·프로듀서) 인물 수. 2026-11-27 응답 확인:
 *  녹음의 relations[] (target-type artist 또는 work), work.relations[]에 작품 단위 artist 관계가 들어온다 */
const CORE = new Set(["composer", "lyricist", "writer", "arranger", "producer"]);
function coreArtists(rec) {
  const ids = new Set();
  const take = (rel) => {
    if (!rel.artist) return;
    const task = (rel["attribute-values"]?.task ?? "").trim().toLowerCase();
    if (CORE.has(rel.type) || CORE.has(task)) ids.add(rel.artist.id);
  };
  for (const rel of rec.relations ?? []) {
    take(rel);
    for (const w of rel.work?.relations ?? []) take(w);
  }
  return ids.size;
}

function indexCredits(workId) {
  try {
    const sh = JSON.parse(fs.readFileSync(path.join(IDX_W, `${workId.slice(0, 3)}.json`), "utf8"));
    return (sh[workId]?.c ?? []).filter(([, code]) => code !== "O").length;
  } catch {
    return 0;
  }
}

async function main() {
  if (!fs.existsSync(IDX_W)) throw new Error("public/idx/v1 이 없습니다 (scripts/build_index.py로 먼저 만들기)");
  const feed = (await (await fetch(RSS)).json()).feed;
  const results = feed?.results ?? [];
  if (!results.length) throw new Error("RSS 결과가 비었습니다");
  const songs = [];
  const popularCredit = [];
  for (const r of results) {
    if (songs.length >= WANT) break;
    try {
      const q = `recording:"${r.name.replace(/"/g, " ")}" AND artist:"${r.artistName.replace(/"/g, " ")}"`;
      let s = await mb("recording", { query: q, limit: "5" });
      let hit = (s.recordings ?? []).find((x) => (x.score ?? 0) >= 90 && norm(x.title) === norm(r.name));
      if (!hit && r.releaseDate) {
        // 가수 이름 표기가 달라(한글/영문) 못 찾으면 제목만으로 찾고, 첫 발매일이 Apple 발매일 ±45일인 녹음만 받는다
        const want = Date.parse(r.releaseDate);
        s = await mb("recording", { query: `recording:"${r.name.replace(/"/g, " ")}"`, limit: "10" });
        hit = (s.recordings ?? []).find((x) => {
          const t = Date.parse((x["first-release-date"] ?? "").padEnd(10, "-01").slice(0, 10));
          return (x.score ?? 0) >= 90 && norm(x.title) === norm(r.name) && Number.isFinite(t) && Math.abs(t - want) <= 45 * 86400000;
        });
      }
      if (!hit) {
        console.log(`- 맞는 녹음 없음: ${r.name} / ${r.artistName}`);
        continue;
      }
      const d = await mb(`recording/${hit.id}`, { inc: "artist-rels+work-rels+work-level-rels" });
      const works = (d.relations ?? []).filter((x) => x.work).map((x) => x.work.id);
      const n = Math.max(0, ...works.map(indexCredits));
      // 핵심 크레딧이 2명 이상이어야 통과 (1명이면 추천 후보가 적어 시작 곡으로 부적합). 색인이 2명 미만이면 MusicBrainz 관계로 한 번 더 센다
      const apiN = n >= 2 ? 0 : coreArtists(d);
      if (n < 2 && apiN < 2) {
        console.log(`- 크레딧 부족(색인 ${n}명, MusicBrainz 핵심 크레딧 ${apiN}명): ${r.name} / ${r.artistName}`);
        continue;
      }
      popularCredit.push(n >= 2 ? "index" : "api");
      songs.push({
        id: hit.id,
        title: hit.title,
        artist: (hit["artist-credit"] ?? []).map((a) => (a.name ?? "") + (a.joinphrase ?? "")).join("") || r.artistName,
        isrc: hit.isrcs?.[0],
        releaseGroupId: hit.releases?.[0]?.["release-group"]?.id,
        popular: true,
      });
      console.log(`+ ${hit.title} / ${r.artistName} (${n >= 2 ? `색인 크레딧 ${n}명` : `MusicBrainz 핵심 크레딧 ${apiN}명`})`);
    } catch (e) {
      console.log(`- 실패: ${r.name}: ${e.message}`);
    }
  }
  const popularCount = songs.length;
  if (popularCount < WANT) {
    // 기존 예시 곡으로 채운다 (코드의 EXAMPLES: 크레딧 후보가 5곡 이상인 것을 확인한 곡)
    const ts = fs.readFileSync(path.join(ROOT, "src", "components", "swipe", "examples.ts"), "utf8");
    const fixed = [...ts.matchAll(/\{\s*id: "([^"]+)",\s*title: "([^"]+)",\s*artist: "([^"]+)",\s*isrc: "([^"]+)",(?:\s*releaseGroupId: "([^"]+)",)?\s*\}/g)].map((m) => ({
      id: m[1],
      title: m[2],
      artist: m[3],
      isrc: m[4],
      releaseGroupId: m[5],
    }));
    for (const f of fixed) {
      if (songs.length >= WANT) break;
      if (!songs.some((s) => s.id === f.id || norm(s.title) === norm(f.title))) songs.push(f);
    }
  }
  if (songs.length < WANT) throw new Error(`예시 곡이 ${songs.length}개뿐입니다 (필요 ${WANT})`);
  console.log(`인기곡 ${popularCount}곡 통과 (색인 ${popularCredit.filter((x) => x === "index").length}, MusicBrainz 확인 ${popularCredit.filter((x) => x === "api").length}), 기존 예시 곡 ${songs.length - popularCount}곡으로 채움`);
  const updated = new Date(feed.updated);
  const out = {
    title: "요즘 많이 듣는 곡",
    source: "Apple Music 한국 인기곡 RSS (popular: true인 곡만 해당, 나머지는 기존 예시 곡)",
    date: (Number.isNaN(updated.getTime()) ? new Date() : updated).toISOString().slice(0, 10),
    songs,
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(`저장: ${OUT} (${out.date})`);
}

main().catch((e) => {
  console.warn(`examples.json을 갱신하지 못해 기존 파일을 둡니다: ${e.message}`);
});
