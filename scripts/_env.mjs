/**
 * 저장소 루트 .env.local에서 키를 읽는다 (git 제외 파일). 값은 절대 출력·기록하지 않는다.
 * 이미 환경 변수로 있으면 그 값을 쓴다 (Colab Secrets, Vercel 환경 변수 등).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadEnv(names) {
  const out = {};
  const file = join(ROOT, ".env.local");
  const fromFile = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) fromFile[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  const missing = [];
  for (const n of names) {
    const v = process.env[n] || fromFile[n];
    if (v) out[n] = v;
    else missing.push(n);
  }
  if (missing.length) {
    console.error(`키가 없습니다: ${missing.join(", ")} (.env.local 또는 환경 변수)`);
    process.exit(2);
  }
  return out;
}

/** 출력에 키 값이 섞이지 않도록 마스킹 */
export function redact(text, secrets) {
  let s = String(text);
  for (const v of Object.values(secrets)) if (v && v.length >= 6) s = s.split(v).join("[REDACTED]");
  return s;
}

export const UA = "DBdigging-probe/0.1 (non-commercial research)";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
