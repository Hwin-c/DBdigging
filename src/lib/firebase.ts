import { getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";

/**
 * Firebase 웹 앱 공개 설정값 (firebase apps:sdkconfig web --project db-digging).
 * 비밀 키나 서비스 계정 키는 절대 넣지 않는다.
 * Next.js 정적 export(SSR 빌드)에서 실행되지 않도록 브라우저에서만 초기화한다.
 */
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCo2BIGYJmln7IYT8ZYRdCTNCVE4nlQ5kM",
  authDomain: "db-digging.firebaseapp.com",
  projectId: "db-digging",
  storageBucket: "db-digging.firebasestorage.app",
  messagingSenderId: "521775046378",
  appId: "1:521775046378:web:1c30cecd143dc6647d0193",
} as const;

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp | null {
  if (typeof window === "undefined") return null;
  if (!appInstance) {
    appInstance = getApps()[0] ?? initializeApp(FIREBASE_CONFIG);
  }
  return appInstance;
}

export function getFirebaseAuth(): Auth | null {
  const app = getFirebaseApp();
  if (!app) return null;
  if (!authInstance) authInstance = getAuth(app);
  return authInstance;
}

export function getFirebaseDb(): Firestore | null {
  const app = getFirebaseApp();
  if (!app) return null;
  if (!dbInstance) dbInstance = getFirestore(app);
  return dbInstance;
}
