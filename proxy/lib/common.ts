/**
 * 공통: 환경 변수, CORS, 응답, 캐시 헤더, IP당 요청 제한.
 * Vercel Functions(웹 표준 Request/Response). 키 값은 응답·로그에 넣지 않는다.
 */

/** 환경 변수 (Node 타입 없이 읽는다: 사이트 tsconfig에서도 타입 검사가 되도록) */
export function env(name: string): string | undefined {
  const p = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env?.[name];
}

/* ───────── CORS ───────── */

const ALLOWED_EXACT = new Set(["https://db-digging.web.app", "http://localhost:3000"]);
/** Firebase Hosting 미리보기 채널: https://db-digging--<채널>-<해시>.web.app */
const ALLOWED_PREVIEW = /^https:\/\/db-digging--[a-z0-9-]+\.web\.app$/;

export function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  return ALLOWED_EXACT.has(origin) || ALLOWED_PREVIEW.test(origin) ? origin : null;
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept-Language",
    "Access-Control-Max-Age": "86400",
    // CDN 캐시가 Origin별로 따로 저장되도록 (Allow-Origin 값이 다르므로)
    Vary: "Origin",
  };
}

/* ───────── 응답 ───────── */

/** 캐시되는 응답의 Vary */
export const VARY_CACHED = "Origin, Accept-Language";

/** 성공 응답 캐시: CDN 1일, 그 뒤 1주일은 오래된 응답을 주면서 뒤에서 갱신 */
export const CACHE_OK = "public, s-maxage=86400, stale-while-revalidate=604800";

export function json(body: unknown, status: number, origin: string | null, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": status === 200 ? CACHE_OK : "no-store",
      ...(origin ? corsHeaders(origin) : {}),
      // 캐시되는 응답은 Origin(Allow-Origin 값)과 Accept-Language(곡 제목 언어)마다 따로 저장
      ...(status === 200 ? { Vary: VARY_CACHED } : {}),
      ...extra,
    },
  });
}

/** 외부 API 오류는 숨기지 않고 {error, status, retryAfter}로 돌려준다 */
export class UpstreamError extends Error {
  constructor(
    public service: string,
    public status: number,
    public retryAfter: number | null,
  ) {
    super(`${service} ${status}`);
  }
}

export function upstreamResponse(e: UpstreamError, origin: string | null): Response {
  return json(
    { error: `${e.service} 오류`, status: e.status, retryAfter: e.retryAfter },
    e.status === 429 || e.status >= 500 ? e.status : 502,
    origin,
    e.retryAfter != null ? { "Retry-After": String(e.retryAfter) } : {},
  );
}

export function retryAfterOf(res: Response): number | null {
  const v = res.headers.get("retry-after");
  const n = v == null ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
}

/* ───────── 요청 제한: IP당 분당 60회 (함수 인스턴스 메모리 기준, 최선 노력) ───────── */

export const RATE = { LIMIT: 60, WINDOW_MS: 60_000 };
const hits = new Map<string, { n: number; start: number }>();

function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  return (xff?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim();
}

/** 넘으면 남은 초, 아니면 null */
function rateLimited(req: Request, now = Date.now()): number | null {
  const ip = clientIp(req);
  const h = hits.get(ip);
  if (!h || now - h.start >= RATE.WINDOW_MS) {
    hits.set(ip, { n: 1, start: now });
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.start >= RATE.WINDOW_MS) hits.delete(k);
    return null;
  }
  h.n++;
  return h.n > RATE.LIMIT ? Math.ceil((h.start + RATE.WINDOW_MS - now) / 1000) : null;
}

/**
 * 공통 입구: OPTIONS(사전 요청)·CORS·요청 제한을 처리한다.
 * 허용하지 않는 Origin(Origin 없는 요청 포함)은 403. 통과하면 null과 허용 Origin을 돌려준다.
 */
export function gate(req: Request): { stop: Response | null; origin: string | null } {
  const origin = allowedOrigin(req.headers.get("origin"));
  if (!origin) return { stop: json({ error: "허용하지 않는 Origin", status: 403, retryAfter: null }, 403, null), origin: null };
  if (req.method === "OPTIONS") return { stop: new Response(null, { status: 204, headers: corsHeaders(origin) }), origin };
  const wait = rateLimited(req);
  if (wait != null)
    return {
      stop: json({ error: "요청이 너무 많습니다", status: 429, retryAfter: wait }, 429, origin, { "Retry-After": String(wait) }),
      origin,
    };
  return { stop: null, origin };
}

/* ───────── 핸들러 공통 래퍼 ───────── */

const SECRET_NAMES = ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "GENIUS_ACCESS_TOKEN"];

/** 로그에 남길 문자열에서 키 값을 가린다 */
export function redact(text: string): string {
  let s = text;
  for (const n of SECRET_NAMES) {
    const v = env(n);
    if (v && v.length >= 6) s = s.split(v).join("[REDACTED]");
  }
  return s;
}

/**
 * 모든 핸들러 공통: 사전 요청·CORS·요청 제한을 거친 뒤 본문을 실행한다.
 * 어떤 오류도 CORS 헤더가 붙은 JSON {error, status, retryAfter}로 돌려준다 (응답에는 고정 문구만, 키 값 없음).
 */
export function handler(fn: (req: Request, origin: string) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    let origin: string | null = null;
    try {
      const g = gate(req);
      origin = g.origin;
      if (g.stop) return g.stop;
      return await fn(req, origin as string);
    } catch (e) {
      if (e instanceof UpstreamError) return upstreamResponse(e, origin);
      const detail = e instanceof Error ? `${e.name}: ${e.message}` : typeof e;
      console.error(`[proxy] ${new URL(req.url).pathname} 처리 중 오류 ${redact(detail).slice(0, 300)}`);
      return json({ error: "서버 오류", status: 500, retryAfter: null }, 500, origin);
    }
  };
}

/* ───────── 문자열 비교 (scripts/genius_probe.mjs 규칙) ───────── */

export const norm = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");

/** 괄호 안 별칭도 비교 후보로: "밤편지 (Through the Night)" → [전체, 밤편지, Through the Night] */
export function titleKeys(t: string | null | undefined): Set<string> {
  const out = new Set([norm(t)]);
  const m = (t ?? "").match(/^(.*?)\s*[([（]\s*([^)\]）]+?)\s*[)\]）]\s*$/);
  if (m) {
    out.add(norm(m[1]));
    out.add(norm(m[2]));
  }
  out.delete("");
  return out;
}

export const overlapTitle = (a: string, b: string) => {
  const kb = titleKeys(b);
  return [...titleKeys(a)].some((x) => kb.has(x));
};

export const overlapArtist = (a: string, b: string) => {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
};
