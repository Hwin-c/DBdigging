"""
MusicBrainz 덤프(CC0)에서 뽑은 TSV로 정적 크레딧 색인을 만든다.

입력(--in, gz TSV, 머리글 없음):
  works.tsv.gz                 작품ID, 제목, 구분설명
  work_credits.tsv.gz          작품ID, 인물ID, 역할
  work_recordings.tsv.gz       작품ID, 녹음ID, 관계종류(performance)
  artists_from_works.tsv.gz    인물ID, 이름, 구분설명
  recording_occurrences.tsv.gz 녹음ID, 제목, 가수표기, 가수ID들(;), 길이, ISRC들(;), 날짜, 발매상태  (발매마다 한 줄)
  DUMP_VERSION                 덤프 이름

출력(--out, 기본 public/idx/v1):
  meta.json
  p/{인물ID 앞 2글자}.json  { 인물ID: { n, d?, w: [[작품ID, 역할코드]] } }
  w/{작품ID 앞 3글자}.json  { 작품ID: { t, c: [[인물ID, 역할코드]], r: { id, t, a, i, is?, y } } }
      i  = 대표 ISRC (가장 많은 발매에 붙은 것)
      is = 같은 녹음의 ISRC 목록, 가장 이른 발매 순 최대 3개 (대표 하나뿐이면 생략)

규칙
  1) 녹음 합치기: 녹음ID별 가장 이른 날짜, Official 여부, 대표 ISRC(가장 많은 발매에 붙은 것).
     제목·가수는 Official이고 이른 발매 기준
  2) 대표 녹음: 작품의 녹음 중 반주·버전 녹음 제외(src/lib/filters.ts와 같은 규칙) → ISRC 있음 → Official → 이른 날짜
     (같으면 발매 수가 많은 쪽, 그다음 녹음ID)
  3) 범위: 대표 녹음에 ISRC가 있는 작품만, 그런 작품이 하나라도 있는 인물만
     ISRC 있는 녹음이 항상 먼저이므로 ISRC 없는 발매 행은 처음부터 읽지 않는다
  4) 역할 코드: 작곡 C, 작사 L, 작사·작곡 W, 편곡 A, 그 밖 O. 한 사람이 한 작품에 여러 역할이면 이어 붙인다
     (작곡+작사 → W, 예: "CA", "WA")

DuckDB(pip로만 설치, 프로젝트 의존성 아님)로 gz TSV를 직접 읽고, 메모리가 모자라면 --db 옆 임시 폴더로 넘긴다.
MusicBrainz API는 호출하지 않는다.

사용: python scripts/build_index.py [--in DIR] [--out DIR] [--db FILE] [--reuse] [--memory 3GB]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import time
from datetime import date, datetime, timezone

import duckdb
from duckdb.sqltypes import BOOLEAN, VARCHAR

# 상한: 넘으면 출력을 확정하지 않고 멈춘다
MAX_TOTAL_BYTES = 1_000_000_000  # 1GB
MAX_SHARD_BYTES = 2_000_000  # 2MB
P_SHARD = 2  # 인물ID 앞 글자 수
W_SHARD = 3  # 작품ID 앞 글자 수

# 날짜 비교용: 정밀도가 낮은 날짜는 그 기간의 마지막 날로 본다
# ("2013"을 그대로 비교하면 "2013-04-19"보다 앞서서, 연도만 있는 커버가 원곡보다 이른 것으로 잡힌다)
DATE_KEY_SQL = """CASE length(date) WHEN 4 THEN date || '-12-31' WHEN 7 THEN date || '-31'
  ELSE coalesce(date, '9999') END"""
# 발매 전 판단용: 정밀도가 낮은 날짜는 그 기간의 첫날로 본다 ("2026" → 2026-01-01, 올해 안이면 이미 나온 것으로)
DATE_START_SQL = """CASE length(date) WHEN 4 THEN date || '-01-01' WHEN 7 THEN date || '-01'
  ELSE coalesce(date, '9999') END"""

# 노래가 아닌 트랙 (src/lib/filters.ts NON_SONG와 같음)
NON_SONG_MIN_LENGTH_MS = 60_000
PROMO_STATUSES = ("Promotion", "Bootleg")

ROLE_CODE_SQL = """CASE role WHEN '작곡' THEN 'C' WHEN '작사' THEN 'L' WHEN '작사·작곡' THEN 'W'
  WHEN '편곡' THEN 'A' ELSE 'O' END"""

# ───────── src/lib/filters.ts 규칙 (Python re: [\W_] = 글자·숫자가 아닌 문자) ─────────

BACKING_WORDS = re.compile(r"(?:^|[\W_])(inst\.?|instrumental|karaoke|off ?vocal)(?=$|[\W_])", re.I)
BACKING_KO = re.compile(r"반주|노래방")
MR_UPPER = re.compile(r"(?:^|[\W_])MR(?![.]|[^\W_])")
MR_IN_BRACKETS = re.compile(r"[(\[{（【「『［][^)\]}）】」』］]*\bmr\b(?!\.)[^)\]}）】」』］]*[)\]}）】」』］]", re.I)
VERSION_WORDS = re.compile(
    r"(?:^|[\W_])(ver\.?|version|remix|remixed|mix|edit|live|acoustic|demo|sped ?up|slowed|japanese|jpn|english|eng"
    r"|chinese|chn|mandarin|korean|kor|spanish|thai|reprise|rearranged|bonus)(?=$|[\W_])",
    re.I,
)
VERSION_KO = re.compile(r"버전|리믹스|라이브|일본어|영어|중국어|한국어")
# 괄호 (반각·전각), 물결 "～ver.～", 끝의 "-Japanese ver.-", 끝의 "Japanese Version", " - " 뒤
BRACKETS = re.compile(r"[(\[{（【「『［][^)\]}）】」』］]*[)\]}）】」』］]")
WAVES = re.compile(r"[～~〜]([^～~〜]+)[～~〜]")
HYPHEN_TAIL = re.compile(r"(?:^|\s)-([^-]+)-\s*$")
PLAIN_LANG_TAIL = re.compile(
    r"\s((?:japanese|jpn|jp|english|eng|chinese|chn|mandarin|korean|kor|spanish|thai)\s+ver(?:\.|sion)?)\s*$", re.I
)
DASH = re.compile(r"\s[-–—]\s")


def title_suffix(title: str) -> str:
    """제목에서 버전 표기가 붙는 자리 (filters.ts titleSuffix와 같음)"""
    parts = list(BRACKETS.findall(title))
    parts += WAVES.findall(title)
    h = HYPHEN_TAIL.search(title)
    if h:
        parts.append(h.group(1))
    pl = PLAIN_LANG_TAIL.search(title)
    if pl:
        parts.append(pl.group(1))
    parts.append(" ".join(DASH.split(title)[1:]))
    return " ".join(parts)


def is_backing_track(title: str, dis: str = "") -> bool:
    text = f"{title_suffix(title)} {dis}"
    return bool(
        BACKING_WORDS.search(text)
        or BACKING_KO.search(text)
        or MR_UPPER.search(title)
        or MR_UPPER.search(dis)
        or MR_IN_BRACKETS.search(title)
        or re.fullmatch(r"mr", dis.strip(), re.I)
    )


def is_version_recording(title: str, dis: str = "") -> bool:
    text = f"{title_suffix(title)} {dis}"
    return bool(VERSION_WORDS.search(text) or VERSION_KO.search(text))


def excluded(title: str | None) -> bool:
    if not title:
        return False
    return is_backing_track(title) or is_version_recording(title)


def is_non_song(length_ms: int | None, only_promo: bool) -> bool:
    """노래가 아닌 트랙: 길이를 알면 60초 미만, Official 없이 Promotion·Bootleg로만 나옴.
    release-group 부가 유형(Spokenword 등)은 입력 TSV에 없어 색인에서는 적용하지 못한다."""
    return bool((length_ms and length_ms < NON_SONG_MIN_LENGTH_MS) or only_promo)


def is_unreleased(start_date: str | None, today: str) -> bool:
    """첫 발매일(기간의 첫날)이 오늘보다 늦으면 발매 전"""
    return bool(start_date) and start_date != "9999" and start_date > today


def selftest() -> None:
    """filters.ts와 같은 결과인지 확인 (2026-11-19 TS 검사와 같은 사례)"""
    backing = {
        "Supernova (Inst.)": True,
        "Supernova (Instrumental)": True,
        "Supernova (MR)": True,
        "Supernova - MR": True,
        "Supernova (mr ver.)": True,
        "Mr. Chu": False,
        "Mr.Mr.": False,
        "Mr. Chu (On Stage)": False,
        "Mr Brightside": False,
        "Mr.Mr. (Inst.)": True,
        "Instinct": False,
        "Karaoke Night": False,
        "밤편지 (반주)": True,
        "Flutter": False,
        "MR. SIMPLE": False,
    }
    version = {
        "Supernova (Japanese ver.)": True,
        "Hot Mess (English Ver.)": True,
        "Get Lucky (radio edit)": True,
        "Remix": False,
        "Mix Tape": False,
        "Flutter": False,
        "Love Shot - Remix": True,
        # 2026-11-30 추가: 버전 표기 형식 확장
        "Birthday Wish -Japanese ver.-": True,
        "Birthday Wish": False,
        "Song ～ver.～": True,
        "Song（Japanese ver.）": True,
        "Song【Live】": True,
        "Song Japanese Version": True,
        "Song (Jpn Ver.)": True,
        "아이와 나의 바다": False,
        "Up - Down": False,
    }
    backing.update({"아이와 나의 바다 (Inst.)": True, "Song（Inst.）": True, "Song「MR」": True})
    bad = [t for t, want in backing.items() if is_backing_track(t) != want]
    bad += [t for t, want in version.items() if is_version_recording(t) != want]
    # 노래가 아닌 트랙·발매 전 (NMIXX "About Music" 18초·홍보용만, "Birthday Wish -Japanese ver.-" 2026-12-09)
    checks = {
        "18초": is_non_song(18_000, False),
        "홍보용만": is_non_song(200_000, True),
        "3분 Official": not is_non_song(180_000, False),
        "길이 모름": not is_non_song(None, False),
        "2026-12-09 발매 전": is_unreleased("2026-12-09", "2026-11-30"),
        "2026(연도만) 발매됨": not is_unreleased("2026-01-01", "2026-11-30"),
        "날짜 모름": not is_unreleased("9999", "2026-11-30"),
    }
    bad += [k for k, ok in checks.items() if not ok]
    if bad:
        sys.exit(f"filters 규칙이 filters.ts와 다릅니다: {bad}")


# ───────── 실행 ─────────


def log(msg: str, t0: float) -> None:
    print(f"[{time.time() - t0:7.1f}s] {msg}", flush=True)


def src(path: str, cols: dict[str, str]) -> str:
    spec = "{" + ", ".join(f"'{k}': '{v}'" for k, v in cols.items()) + "}"
    p = path.replace("\\", "/").replace("'", "''")
    return (
        f"read_csv('{p}', delim='\\t', header=false, quote='', escape='', columns={spec}, "
        f"compression='gzip', null_padding=true)"
    )


def table_exists(con: duckdb.DuckDBPyConnection, name: str) -> bool:
    return bool(
        con.execute("select count(*) from information_schema.tables where table_name = ?", [name]).fetchone()[0]
    )


def build_tables(con: duckdb.DuckDBPyConnection, inp: str, reuse: bool, t0: float) -> None:
    f = lambda name: os.path.join(inp, name)  # noqa: E731

    def step(name: str, sql: str) -> None:
        if reuse and table_exists(con, name):
            log(f"{name}: 기존 표 사용", t0)
            return
        con.execute(f"DROP TABLE IF EXISTS {name}")
        con.execute(f"CREATE TABLE {name} AS {sql}")
        n = con.execute(f"select count(*) from {name}").fetchone()[0]
        log(f"{name}: {n:,}행", t0)

    step(
        "credits",
        f"""SELECT TRY_CAST(w AS UUID) w, TRY_CAST(p AS UUID) p, {ROLE_CODE_SQL} code
            FROM {src(f('work_credits.tsv.gz'), {'w': 'VARCHAR', 'p': 'VARCHAR', 'role': 'VARCHAR'})}
            WHERE TRY_CAST(w AS UUID) IS NOT NULL AND TRY_CAST(p AS UUID) IS NOT NULL""",
    )
    step(
        "wr",
        f"""SELECT DISTINCT TRY_CAST(w AS UUID) w, TRY_CAST(r AS UUID) r
            FROM {src(f('work_recordings.tsv.gz'), {'w': 'VARCHAR', 'r': 'VARCHAR', 't': 'VARCHAR'})}
            WHERE t = 'performance' AND TRY_CAST(r AS UUID) IS NOT NULL
              AND TRY_CAST(w AS UUID) IN (SELECT DISTINCT w FROM credits)""",
    )
    step("need", "SELECT DISTINCT r FROM wr")
    # 3GB gz를 한 번만 읽는다: 필요한 녹음 + ISRC 있는 발매 행만
    step(
        "occ",
        f"""SELECT TRY_CAST(o.r AS UUID) r, o.title, o.artist, o.ids, o.isrc,
                   NULLIF(o.date, '') date, o.status
            FROM {src(f('recording_occurrences.tsv.gz'), {'r': 'VARCHAR', 'title': 'VARCHAR', 'artist': 'VARCHAR', 'ids': 'VARCHAR', 'len': 'VARCHAR', 'isrc': 'VARCHAR', 'date': 'VARCHAR', 'status': 'VARCHAR'})} o
            WHERE coalesce(o.isrc, '') <> '' AND TRY_CAST(o.r AS UUID) IN (SELECT r FROM need)""",
    )
    # 녹음 길이 (occ에는 길이 열이 없어 길이만 한 번 더 읽는다). 발매마다 다를 수 있어 중앙값
    step(
        "rec_len",
        f"""SELECT TRY_CAST(o.r AS UUID) r, median(TRY_CAST(o.len AS BIGINT)) len
            FROM {src(f('recording_occurrences.tsv.gz'), {'r': 'VARCHAR', 'title': 'VARCHAR', 'artist': 'VARCHAR', 'ids': 'VARCHAR', 'len': 'VARCHAR', 'isrc': 'VARCHAR', 'date': 'VARCHAR', 'status': 'VARCHAR'})} o
            WHERE coalesce(o.isrc, '') <> '' AND coalesce(o.len, '') <> ''
              AND TRY_CAST(o.r AS UUID) IN (SELECT r FROM need)
            GROUP BY 1""",
    )
    # YouTube 영상 ID: 녹음마다 가장 많이 연결된 것 하나 (watch?v=, youtu.be/, music.youtube.com, /embed/)
    step(
        "rec_yt",
        f"""SELECT r, arg_max(v, {{'n': n, 'v': v}}) v FROM (
              SELECT TRY_CAST(r AS UUID) r,
                     regexp_extract(u, '(?:[?&]v=|youtu\\.be/|/embed/|/shorts/)([A-Za-z0-9_-]{{11}})', 1) v,
                     count(*) n
              FROM {src(f('recording_youtube_occ.tsv.gz'), {'r': 'VARCHAR', 'u': 'VARCHAR'})}
              WHERE TRY_CAST(r AS UUID) IN (SELECT r FROM need)
              GROUP BY 1, 2)
            WHERE v <> '' GROUP BY r""",
    )
    # 녹음 합치기: 제목·가수는 Official이고 이른 발매 기준
    step(
        "rec",
        f"""SELECT r,
              arg_min(title, {{'o': status IS DISTINCT FROM 'Official', 'd': {DATE_KEY_SQL}}}) title,
              arg_min(artist, {{'o': status IS DISTINCT FROM 'Official', 'd': {DATE_KEY_SQL}}}) artist,
              arg_min(ids, {{'o': status IS DISTINCT FROM 'Official', 'd': {DATE_KEY_SQL}}}) ids,
              min({DATE_KEY_SQL}) first_date,
              min({DATE_START_SQL}) start_date,
              bool_or(status = 'Official') official,
              bool_and(coalesce(status, '') IN {PROMO_STATUSES}) only_promo,
              count(*) occ_n
            FROM occ GROUP BY r""",
    )
    # 대표 ISRC: ISRC 합집합 중 가장 많은 발매에 붙은 것
    step(
        "rec_isrc",
        """SELECT r, arg_max(i, {'n': n, 'i': i}) isrc, count(*) isrc_n FROM (
              SELECT r, i, count(*) n FROM (SELECT r, trim(unnest(string_split(isrc, ';'))) i FROM occ)
              WHERE i <> '' GROUP BY r, i)
            GROUP BY r""",
    )
    # ISRC 목록: ISRC마다 가장 이른 발매 날짜, 이른 순(같으면 발매 수 많은 순) 최대 3개
    step(
        "rec_isrcs",
        f"""SELECT r, list(i ORDER BY d, n DESC, i)[1:3] isrcs FROM (
              SELECT r, i, min(dk) d, count(*) n FROM (
                SELECT r, {DATE_KEY_SQL} dk, trim(unnest(string_split(isrc, ';'))) i FROM occ)
              WHERE i <> '' GROUP BY r, i)
            GROUP BY r""",
    )
    # 대표 녹음: 반주·버전 녹음, 노래가 아닌 트랙(60초 미만·홍보용만), 발매 전 녹음은 뺀다
    today = date.today().isoformat()
    step(
        "rep",
        f"""SELECT wr.w, rec.r, rec.title, rec.artist, rec.first_date, ri.isrc, rs.isrcs,
                   rl.len, ry.v yt, len(string_split(coalesce(rec.ids, ''), ';')) n
            FROM wr JOIN rec USING (r) JOIN rec_isrc ri USING (r) JOIN rec_isrcs rs USING (r)
                 LEFT JOIN rec_len rl USING (r) LEFT JOIN rec_yt ry USING (r)
            WHERE NOT excluded(rec.title)
              AND NOT rec.only_promo
              AND (rl.len IS NULL OR rl.len >= {NON_SONG_MIN_LENGTH_MS})
              AND rec.start_date <= '{today}'
            QUALIFY row_number() OVER (
              PARTITION BY wr.w ORDER BY rec.official DESC, rec.first_date, rec.occ_n DESC, rec.r) = 1""",
    )
    step(
        "wc",
        """SELECT w, p,
              concat(
                CASE WHEN bool_or(code = 'W') OR (bool_or(code = 'C') AND bool_or(code = 'L')) THEN 'W'
                     ELSE concat(CASE WHEN bool_or(code = 'C') THEN 'C' ELSE '' END,
                                 CASE WHEN bool_or(code = 'L') THEN 'L' ELSE '' END) END,
                CASE WHEN bool_or(code = 'A') THEN 'A' ELSE '' END,
                CASE WHEN bool_or(code = 'O') THEN 'O' ELSE '' END) code
            FROM credits WHERE w IN (SELECT w FROM rep) GROUP BY w, p""",
    )
    step(
        "works",
        f"""SELECT TRY_CAST(w AS UUID) w, any_value(t) t FROM {src(f('works.tsv.gz'), {'w': 'VARCHAR', 't': 'VARCHAR', 'd': 'VARCHAR'})}
            WHERE TRY_CAST(w AS UUID) IN (SELECT w FROM rep) GROUP BY 1""",
    )
    step(
        "artists",
        f"""SELECT TRY_CAST(p AS UUID) p, any_value(n) n, any_value(d) d FROM {src(f('artists_from_works.tsv.gz'), {'p': 'VARCHAR', 'n': 'VARCHAR', 'd': 'VARCHAR'})}
            WHERE TRY_CAST(p AS UUID) IN (SELECT DISTINCT p FROM wc) GROUP BY 1""",
    )


def year(d: str | None) -> int | None:
    if not d or d == "9999" or not d[:4].isdigit():
        return None
    return int(d[:4])


def dump(obj: dict) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def make_work(row) -> dict:
    r = {"id": row[4], "t": row[5], "a": row[6], "i": row[7]}
    isrcs = list(row[9] or [])
    if isrcs and isrcs != [row[7]]:  # 대표 ISRC와 같은 하나뿐이면 생략해 용량을 아낀다
        r["is"] = isrcs
    r["y"] = year(row[8])
    if row[10]:
        r["l"] = round(row[10] / 1000)  # 길이 (초): 미리듣기 결과 길이 검사용
    if row[11]:
        r["yt"] = row[11]  # YouTube 영상 ID (최대 1개)
    if row[12] and row[12] > 1:
        r["n"] = row[12]  # artist-credit 수: 가수 칩을 나눌 때 그룹명 안의 &와 구분
    return {"t": row[2], "c": row[3] or [], "r": r}


def write_shards(con: duckdb.DuckDBPyConnection, sql: str, folder: str, make, sizes: dict[str, int]) -> int:
    """sql은 (shard, key, ...) 순으로 shard 정렬. 조각마다 파일 하나"""
    os.makedirs(folder, exist_ok=True)
    cur = con.execute(sql)
    shard, buf, n = None, {}, 0

    def flush():
        if shard is None:
            return
        data = dump(buf)
        path = os.path.join(folder, f"{shard}.json")
        with open(path, "wb") as fh:
            fh.write(data)
        sizes[path] = len(data)

    while True:
        rows = cur.fetchmany(20000)
        if not rows:
            break
        for row in rows:
            if row[0] != shard:
                flush()
                shard, buf = row[0], {}
            buf[row[1]] = make(row)
            n += 1
    flush()
    return n


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--in", dest="inp", default=r"C:\Users\USER\Desktop\mb_index_out")
    ap.add_argument("--out", default=os.path.join(root, "public", "idx", "v1"))
    ap.add_argument("--db", default=os.path.join(tempfile.gettempdir(), "dbdig_index.duckdb"))
    ap.add_argument("--memory", default="3GB")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--reuse", action="store_true", help="이미 만든 중간 표를 다시 쓰기 (덤프 재읽기 생략)")
    ap.add_argument("--rebuild", default="", help="--reuse일 때도 다시 만들 표 (쉼표 구분, 예: rec,rep,wc,works,artists)")
    args = ap.parse_args()

    selftest()
    t0 = time.time()
    with open(os.path.join(args.inp, "DUMP_VERSION"), encoding="utf-8") as fh:
        dump_version = fh.read().strip()

    tmpdir = args.db + ".tmp"
    os.makedirs(tmpdir, exist_ok=True)
    con = duckdb.connect(args.db)
    con.execute(f"SET temp_directory='{tmpdir.replace(chr(92), '/')}'")
    con.execute(f"SET memory_limit='{args.memory}'")
    con.execute(f"SET threads={args.threads}")
    con.execute("SET preserve_insertion_order=false")
    con.create_function("excluded", excluded, [VARCHAR], BOOLEAN)
    log(f"덤프 {dump_version}, DB {args.db}, 메모리 {args.memory}", t0)

    for name in filter(None, args.rebuild.split(",")):
        con.execute(f"DROP TABLE IF EXISTS {name.strip()}")
    build_tables(con, args.inp, args.reuse, t0)

    staging = args.out.rstrip("\\/") + ".tmp"
    shutil.rmtree(staging, ignore_errors=True)
    sizes: dict[str, int] = {}

    works_sql = f"""
        SELECT substr(rep.w::VARCHAR, 1, {W_SHARD}) sh, rep.w::VARCHAR w, coalesce(works.t, rep.title) t,
               (SELECT list([wc.p::VARCHAR, wc.code] ORDER BY wc.code, wc.p) FROM wc WHERE wc.w = rep.w) c,
               rep.r::VARCHAR r, rep.title rt, rep.artist ra, rep.isrc, rep.first_date, rep.isrcs,
               rep.len, rep.yt, rep.n
        FROM rep LEFT JOIN works ON works.w = rep.w
        ORDER BY sh"""
    n_works = write_shards(
        con,
        works_sql,
        os.path.join(staging, "w"),
        make_work,
        sizes,
    )
    log(f"작품 조각 완료: {n_works:,}개", t0)

    people_sql = f"""
        SELECT substr(wc.p::VARCHAR, 1, {P_SHARD}) sh, wc.p::VARCHAR p, any_value(a.n) n, any_value(a.d) d,
               list([wc.w::VARCHAR, wc.code] ORDER BY rep.first_date DESC, wc.w) ws
        FROM wc JOIN rep ON rep.w = wc.w LEFT JOIN artists a ON a.p = wc.p
        GROUP BY wc.p ORDER BY sh"""

    def person(row):
        o = {"n": row[2] or row[1]}
        if row[3]:
            o["d"] = row[3]
        o["w"] = row[4]
        return o

    n_people = write_shards(con, people_sql, os.path.join(staging, "p"), person, sizes)
    log(f"인물 조각 완료: {n_people:,}명", t0)

    vals = sorted(sizes.values())
    total = sum(vals)
    biggest = max(sizes.items(), key=lambda kv: kv[1])
    by_kind = {
        k: [v for p, v in sizes.items() if os.sep + k + os.sep in p or f"/{k}/" in p.replace(os.sep, "/")]
        for k in ("p", "w")
    }
    meta = {
        "version": 1,
        "dump": dump_version,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "counts": {"people": n_people, "works": n_works, "files": len(sizes) + 1},
        "shards": {
            "p": f"p/{{인물ID 앞 {P_SHARD}글자}}.json → {{인물ID: {{n, d?, w: [[작품ID, 역할코드]]}}}}",
            "w": f"w/{{작품ID 앞 {W_SHARD}글자}}.json → {{작품ID: {{t, c: [[인물ID, 역할코드]], r: {{id, t, a, i, is?, y, l?, yt?, n?}}}}}}",
        },
        "roles": {"C": "작곡", "L": "작사", "W": "작사·작곡", "A": "편곡", "O": "그 밖"},
        "license": "Data: MusicBrainz (CC0)",
    }
    with open(os.path.join(staging, "meta.json"), "wb") as fh:
        fh.write(json.dumps(meta, ensure_ascii=False, indent=1).encode("utf-8"))

    def stat(name, xs):
        return f"{name}: {len(xs)}개, 평균 {sum(xs) / len(xs) / 1024:.0f}KB, 최대 {max(xs) / 1024:.0f}KB"

    print(json.dumps(meta["counts"], ensure_ascii=False))
    print(f"전체 {total / 1024 / 1024:.1f}MB · {stat('인물 조각', by_kind['p'])} · {stat('작품 조각', by_kind['w'])}")
    print(f"가장 큰 조각 {os.path.relpath(biggest[0], staging)} {biggest[1] / 1024:.0f}KB")

    over = total > MAX_TOTAL_BYTES or vals[-1] > MAX_SHARD_BYTES
    if over:
        big = sorted(((v, os.path.relpath(p, staging)) for p, v in sizes.items() if v > MAX_SHARD_BYTES), reverse=True)
        print(f"상한 초과: 전체 {total / 1e6:.0f}MB(상한 1GB), 2MB 넘는 조각 {len(big)}개 {big[:10]}")
        print(f"출력을 확정하지 않았습니다. 확인용 결과: {staging}")
        sys.exit(2)
    shutil.rmtree(args.out, ignore_errors=True)
    os.replace(staging, args.out)
    log(f"완료: {args.out}", t0)


if __name__ == "__main__":
    main()
