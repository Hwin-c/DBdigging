# 소리 비슷함 계산식 · 분포 근거 (`audio.ts` · `deck.ts`)

기준 코드: [`src/lib/audio.ts`](../src/lib/audio.ts), [`src/lib/deck.ts`](../src/lib/deck.ts) (ReccoBeats `/v1/audio-features` 응답 기준, 2026-12-03 개편).

> **개편 배경**: 기존 9차원 계산은 보컬 팝 간에 거의 고정된 4개 특성(`instrumentalness ≈ 0`, `speechiness ≈ 0.03`, `liveness ≈ 0.10`, `loudness ≈ -6dB`)을 동일 가중치로 포함해 `√9 = 3`으로 나누므로, 에너지·어쿠스틱 차이가 큰 발라드도 `"비슷"`으로 부풀려지는 문제가 있었다. 이를 체감 분위기에 직결되는 **5개 특성**으로 줄이고, 실제 220곡의 거리 분포 백분위로 기준값을 확정했다.

---

## 1. 특성 · 정규화 · 가중치 (`similarity`, `soundDistance`)

| # | 특성 (`AudioFeatures`) | 원본 범위 | 정규화 식 (`featureVector`) | 클램프 | 가중치 |
|---|---|---|---|---|---|
| 1 | `energy` (에너지) | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 2 | `valence` (밝기) | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 3 | `danceability` (춤추기 좋은 정도) | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 4 | `acousticness` (어쿠스틱) | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 5 | `tempo` (빠르기, BPM) | 60 ~ 180 BPM | `clamp((tempo - 60) / 120, 0, 1)` (`normTempo`) | `[0, 1]` | 1 (동일) |
| - | `instrumentalness`, `speechiness`, `liveness`, `loudness` | - | **제외** (보컬 팝 간 분산이 작아 유사도를 부풀림) | - | 0 |
| - | `key`, `mode` | 0~11, 0/1 | `similarity` 미사용 (`featureChips` 조성 표시용) | - | 0 |

**계산식**
- 5차원 정규화 거리: `distance(a, b) = sqrt( sum_{i=1..5} (va[i] - vb[i])^2 ) / sqrt(5)` (범위 `0 ~ 1`)
- 소리 유사도: `similarity(a, b) = max(0, 1 - distance(a, b))` (범위 `0 ~ 1`)

---

## 2. 실제 곡 220곡 · 무작위 2,000쌍 거리 분포와 기준값

- **표본 수집**: 정적 색인(`public/idx/v1/w/*.json`)에서 가수당 최대 2곡 제한으로 추출한 뒤 ReccoBeats `/v1/audio-features` 실측 특성이 모두 존재하는 **220곡** 확보.
- **시드 및 표본 목록**: Mulberry32 PRNG 시드 **`20261203`**, 무작위 중복 없는 쌍 **2,000쌍**. 전체 220곡 ISRC·제목·가수·5개 특성 표본 목록은 [`docs/sound_sample_20261203.json`](./sound_sample_20261203.json)에 보존.

### 거리 분포 백분위 표 (220곡 · 2,000쌍, seed `20261203`)

| 백분위 | 5차원 거리 (`distance`) | 대응 유사도 (`1 - distance`) | 해석 |
|---|---:|---:|---|
| 최솟값 (min) | `0.0175` | `0.9825` | 거의 동일한 분위기 |
| **10%** (`p10`) | `0.1811` | `0.8189` | 상위 10% 이내로 가까움 |
| **20%** (`p20`) | **`0.2342`** | **`0.7658`** | **"매우 비슷" 경계 (하위 20%)** |
| **50%** (`p50`, 중앙값) | **`0.3526`** | **`0.6474`** | **"비슷" 경계 (하위 50%)** |
| **80%** (`p80`) | `0.5129` | `0.4871` | 뚜렷하게 다른 분위기 |
| 최댓값 (max) | `0.7518` | `0.2482` | 정반대 분위기 |
| 평균 (mean) | `0.3698` | `0.6302` | - |

### 확정한 `simLevel` 기준값 (`SOUND`)

| 판정 | 거리 조건 (`soundDistance`) | 유사도 조건 (`similarity`) | 근거 |
|---|---|---|---|
| **`"매우 비슷"`** | `distance <= 0.23` (`DIST_VERY`) | `similarity >= 0.77` (`SIM_VERY`) | 실측 하위 20%(`0.2342` → 반올림 `0.23`) |
| **`"비슷"`** | `0.23 < distance <= 0.35` (`DIST_SIMILAR`) | `0.65 <= similarity < 0.77` (`SIM_SIMILAR`) | 실측 하위 50%(`0.3526` → 반올림 `0.35`) |
| **`"다른 분위기"`** | `distance > 0.35` | `similarity < 0.65` | 실측 중앙값 초과 (상위 50% 거리) |

---

## 3. `soundDiff` · `modeMatch` · `modeScore` 기준값 (`deck.ts`)

### 3-1. 차이 문구 (`soundDiff`, 최대 2개)

220곡 표본에서 무작위 쌍의 절대 차이 중앙값은 `energy = 0.3000`, `acousticness = 0.3635`다. 이 중앙값의 약 절반인 `0.15`를 뚜렷한 체감 차이 기준으로 삼는다.

| 차원 | 비교 식 | 기준값 | 양수(+) 문구 | 음수(-) 문구 |
|---|---|---|---|---|
| `energy` | `f.energy - base.energy` | `SOUND.DIFF = 0.15` | `더 신나는` | `더 잔잔한` |
| `valence` | `f.valence - base.valence` | `SOUND.DIFF = 0.15` | `더 밝은` | `더 어두운` |
| `danceability` | `f.danceability - base.danceability` | `SOUND.DIFF = 0.15` | `더 그루브한` | `덜 그루브한` |
| `acousticness` | `f.acousticness - base.acousticness` | `SOUND.DIFF = 0.15` | `더 어쿠스틱한` | `더 전자적인` |
| `tempo` | `normTempo(f.tempo) - normTempo(base.tempo)` | `SOUND.TEMPO_DIFF = 0.15` (18 BPM) | `더 빠른` | `더 느린` |

### 3-2. 소리 방향 일치(`modeMatch`) · 정렬 점수(`modeScore`) · 결측 중립값

- 기존 `0.05` 에너지 차이는 체감하기 어려워 `+0.08` / `-0.08`(표본 에너지 중앙 차이 `0.30`의 약 1/4)로 높였고, `"더 잔잔하게"`는 어쿠스틱 편곡 변화(`acousticness +0.10` 이상)도 함께 인정한다.

| 방향 (`SoundMode`) | `modeMatch` (알림 곡 수 판정) | `modeScore` (정렬 기준, 클수록 앞) | `features === null` 중립 점수 |
|---|---|---|---|
| `similar` (비슷한 분위기) | `similarity(base, f) >= 0.65` (`distance <= 0.35`) | `similarity(base, f)` | `0.60` |
| `energetic` (더 신나게) | `f.energy - base.energy >= 0.08` | `f.energy + 0.5*f.danceability + 0.3*normTempo(f.tempo)` | `0.75` |
| `calm` (더 잔잔하게) | `base.energy - f.energy >= 0.08` 또는 `f.acousticness - base.acousticness >= 0.10` | `-f.energy + 0.5*f.acousticness - 0.3*normTempo(f.tempo)` | `-0.30` |
| `new` (다른 분위기) | `similarity(base, f) < 0.65` (`distance > 0.35`) | `1 - similarity(base, f)` | `0.35` |

---

## 4. 기존 사례 전후 비교 (기준: `Love Is Lonely` — NMIXX)

### 5차원 특성값

| 특성 | **Love Is Lonely** (NMIXX, `US5TA2400162`) | **WDA (Whole Different Animal)** (aespa feat. G-DRAGON, `KRA302600178`) | **Crazy for You** (JLS, `GBARL0901332`) | **I Should Be a Bird** (Nina Nesbitt, `GBCEJ2200185`) |
|---|---:|---:|---:|---:|
| `energy` | `0.8140` | *(ReccoBeats 미등록)* | `0.5220` | `0.3240` |
| `valence` | `0.5280` | *(미등록)* | `0.4320` | `0.4480` |
| `danceability` | `0.6620` | *(미등록)* | `0.6380` | `0.5400` |
| `acousticness` | `0.0527` | *(미등록)* | `0.4470` | `0.7730` |
| `tempo` (`normTempo`) | `127.9` BPM (`0.5662`) | *(미등록)* | `138.0` BPM (`0.6498`) | `155.5` BPM (`0.7958`) |

### 계산 과정 및 전후 판정 비교

| 후보 곡 | 이전 9차원 (`sim` / 판정) | 새 5차원 거리 (`d`) | 새 5차원 유사도 (`1-d`) | 새 판정 (`simLevel`) | 새 `soundDiff` · `modeMatch` |
|---|---:|---:|---:|---|---|
| **WDA** (aespa feat. G-DRAGON) | `features=null` (표시 없음) | `null` | `null` | *(소리 정보 없음)* | 카드에 `"소리 정보가 없어 비교하지 못했어요"` 표시 |
| **Crazy for You** (JLS) | `0.8320` / **매우 비슷** | `0.2269` (`sumSq=0.2575`) | `0.7731` | **매우 비슷** (경계 `0.23` 직전) | `["더 어쿠스틱한", "더 잔잔한"]` · `similar=true`, `calm=true` |
| **I Should Be a Bird** (Nina Nesbitt) | `0.7017` / **비슷** | `0.4081` (`sumSq=0.8329`) | `0.5919` | **다른 분위기** (`d > 0.35`) | `["더 어쿠스틱한", "더 잔잔한"]` · `new=true`, `calm=true` |

- **Crazy for You 계산**: `sumSq = (-0.292)^2 + (-0.096)^2 + (-0.024)^2 + (+0.3943)^2 + (+0.0836)^2 = 0.2575`, `d = sqrt(0.2575)/sqrt(5) = 0.2269`, `similarity = 0.7731 >= 0.77` → `"매우 비슷"`.
- **I Should Be a Bird 계산**: `sumSq = (-0.490)^2 + (-0.080)^2 + (-0.122)^2 + (+0.7203)^2 + (+0.2295)^2 = 0.8329`, `d = sqrt(0.8329)/sqrt(5) = 0.4081`, `similarity = 0.5919 < 0.65` → `"다른 분위기"` (어쿠스틱 발라드가 더 이상 `"비슷"`으로 오판되지 않음).
