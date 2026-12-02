# 소리 비슷함 계산식 정리 (`audio.ts` · `deck.ts`)

기준 코드: [`src/lib/audio.ts`](../src/lib/audio.ts), [`src/lib/deck.ts`](../src/lib/deck.ts) (ReccoBeats `/v1/track/{id}/audio-features` 응답 기준).

---

## 1. 특성 · 정규화 · 가중치 (`similarity`)

`similarity(a, b)`는 ReccoBeats의 11개 특성 중 `key`, `mode`를 제외한 **9개 특성**을 0~1로 정규화해 유클리드 거리를 구한다.

| # | 특성 (`AudioFeatures`) | 원본 범위 | 정규화 식 (`featureVector`) | 클램프 (`euclidean`) | 가중치 |
|---|---|---|---|---|---|
| 1 | `danceability` | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 2 | `energy` | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 3 | `valence` | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 4 | `acousticness` | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 5 | `instrumentalness` | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 6 | `speechiness` | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 7 | `liveness` | 0 ~ 1 | 그대로 | `[0, 1]` | 1 (동일) |
| 8 | `tempo` (BPM) | 0 ~ 200+ | `min(tempo / 200, 1)` | `[0, 1]` | 1 (동일) |
| 9 | `loudness` (dB) | -60 ~ 0 | `(loudness + 60) / 60` | `[0, 1]` | 1 (동일) |
| - | `key`, `mode` | 0~11, 0/1 | `similarity` 미사용 (`featureChips` 조성 표시용) | - | 0 |

**계산식**
- 9차원 유클리드 거리: `d = sqrt( sum_{i=1..9} (clamp(va[i]) - clamp(vb[i]))^2 )` (최대 가능 거리 `sqrt(9) = 3`)
- 유사도: `similarity(a, b) = max(0, 1 - d / 3)` (범위 `0 ~ 1`)

---

## 2. 단계 · 차이 문구 · 방향 판정 기준값 (`deck.ts`)

### 2-1. 유사도 3단계 (`simLevel`)

| 함수 / 상수 | 조건 | 결과 |
|---|---|---|
| `SOUND.SIM_VERY` | `similarity >= 0.82` (`d <= 0.54`) | `"매우 비슷"` |
| `SOUND.SIM_SIMILAR` | `0.70 <= similarity < 0.82` (`0.54 < d <= 0.90`) | `"비슷"` |
| 그 미만 | `similarity < 0.70` (`d > 0.90`) | `"다른 분위기"` |

### 2-2. 차이 문구 (`soundDiff`)

5개 차원만 검사해 기준치 이상인 항목을 `|차이| / 기준치`가 큰 순으로 **최대 2개**(`SOUND.MAX_PHRASES = 2`) 뽑는다.

| 차원 | 비교 식 | 기준값 | 양수(+) 문구 | 음수(-) 문구 |
|---|---|---|---|---|
| `energy` | `f.energy - base.energy` | `SOUND.DIFF = 0.15` | `더 신나는` | `더 잔잔한` |
| `valence` | `f.valence - base.valence` | `SOUND.DIFF = 0.15` | `더 밝은` | `더 어두운` |
| `danceability` | `f.danceability - base.danceability` | `SOUND.DIFF = 0.15` | `더 그루브한` | `덜 그루브한` |
| `acousticness` | `f.acousticness - base.acousticness` | `SOUND.DIFF = 0.15` | `더 어쿠스틱한` | `더 전자적인` |
| `tempo` | `(f.tempo - base.tempo) / base.tempo` (`base.tempo > 0`) | `SOUND.TEMPO_RATIO = 0.15` (15%) | `더 빠른` | `더 느린` |

### 2-3. 소리 방향 일치(`modeMatch`) · 정렬 점수(`modeScore`) · 결측 중립값(`byMode`)

| 방향 (`SoundMode`) | `modeMatch` (알림 곡 수 판정) | `modeScore` (정렬 기준, 클수록 앞) | `features === null` 중립 점수 |
|---|---|---|---|
| `similar` (비슷한 분위기) | `similarity(base, f) >= 0.70` | `similarity(base, f)` | `0.68` |
| `energetic` (더 신나게) | `f.energy - base.energy >= 0.05` (`MODE_MIN_ENERGY_DIFF`) | `f.energy + 0.5*f.danceability + 0.3*min(f.tempo/200, 1)` | `0.75` |
| `calm` (더 잔잔하게) | `base.energy - f.energy >= 0.05` | `-f.energy + 0.5*f.acousticness - 0.3*min(f.tempo/200, 1)` | `-0.30` |
| `new` (다른 분위기) | `similarity(base, f) < 0.70` | `1 - similarity(base, f)` | `0.28` |

---

## 3. 실제 카드 3장 계산 예시 (기준: `Love Is Lonely` — NMIXX)

### 기준 곡 & 후보 3곡 ReccoBeats 특성값

| 특성 | **Love Is Lonely** (NMIXX, `US5TA2400162`) | **WDA (Whole Different Animal)** (aespa feat. G-DRAGON, `KRA302600178`) | **Crazy for You** (JLS, `GBARL0901332`) | **I Should Be a Bird** (Nina Nesbitt, `GBCEJ2200185`) |
|---|---:|---:|---:|---:|
| `danceability` | `0.6620` | *(ReccoBeats 미등록)* | `0.6380` | `0.5400` |
| `energy` | `0.8140` | *(미등록)* | `0.5220` | `0.3240` |
| `valence` | `0.5280` | *(미등록)* | `0.4320` | `0.4480` |
| `acousticness` | `0.0527` | *(미등록)* | `0.4470` | `0.7730` |
| `instrumentalness` | `0.0000` (`2.03e-6`) | *(미등록)* | `0.0000` | `0.0000` |
| `speechiness` | `0.0337` | *(미등록)* | `0.0323` | `0.0340` |
| `liveness` | `0.0995` | *(미등록)* | `0.0755` | `0.1150` |
| `tempo` (정규화 `tempo/200`) | `127.949` (`0.6397`) | *(미등록)* | `137.977` (`0.6899`) | `155.494` (`0.7775`) |
| `loudness` (정규화 `(l+60)/60`) | `-5.139` (`0.9143`) | *(미등록)* | `-6.271` (`0.8955`) | `-7.442` (`0.8760`) |

### 카드별 계산 과정

#### 1) `WDA (Whole Different Animal)` — ReccoBeats 미등록 (`features = null`)
- `similarity`, `simLevel`, `soundDiff`, `modeMatch`는 계산하지 않으며 카드에 소리 문구를 표시하지 않는다.
- 대기열 정렬(`byMode`)에서는 `features === null` 중립 점수(`similar: 0.68`, `energetic: 0.75`, `calm: -0.30`, `new: 0.28`)를 받아 소리 정보가 있는 곡들 사이에 자연스럽게 섞인다.

#### 2) `Crazy for You` — JLS (`GBARL0901332`)
- 9차원 차이 벡터 `vc - vb`:
  - `danceability: -0.0240`, `energy: -0.2920`, `valence: -0.0960`, `acousticness: +0.3943`, `instrumentalness: -0.0000`, `speechiness: -0.0014`, `liveness: -0.0240`, `tempo/200: +0.0501`, `(loudness+60)/60: -0.0189`
- 제곱합: `sumSq = 0.253976` → 유클리드 거리 `d = sqrt(0.253976) = 0.5040`
- `similarity = 1 - 0.5040 / 3 = 0.8320`
- `simLevel`: `0.8320 >= 0.82` → **`"매우 비슷"`**
- `soundDiff`: 기준치(`0.15`) 초과 항목은 `acousticness` (`+0.3943`, 배율 `2.63`)과 `energy` (`-0.2920`, 배율 `1.95`) → **`["더 어쿠스틱한", "더 잔잔한"]`**
- `modeMatch`: `similar=true`, `energetic=false` (`-0.292 < 0.05`), `calm=true` (`+0.292 >= 0.05`), `new=false` (`0.832 >= 0.70`)

#### 3) `I Should Be a Bird` — Nina Nesbitt (`GBCEJ2200185`)
- 9차원 차이 벡터 `vc - vb`:
  - `danceability: -0.1220`, `energy: -0.4900`, `valence: -0.0800`, `acousticness: +0.7203`, `instrumentalness: -0.0000`, `speechiness: +0.0003`, `liveness: +0.0155`, `tempo/200: +0.1377`, `(loudness+60)/60: -0.0384`
- 제곱합: `sumSq = 0.800898` → 유클리드 거리 `d = sqrt(0.800898) = 0.8949`
- `similarity = 1 - 0.8949 / 3 = 0.7017`
- `simLevel`: `0.7017 >= 0.70` → **`"비슷"`**
- `soundDiff`: `acousticness` (`+0.7203`, 배율 `4.80`), `energy` (`-0.4900`, 배율 `3.27`), `tempo` (`+21.5%`, 배율 `1.44`) 중 상위 2개 → **`["더 어쿠스틱한", "더 잔잔한"]`**
- `modeMatch`: `similar=true`, `energetic=false`, `calm=true`, `new=false` (`0.7017 >= 0.70`)

---

## 4. 현재 식에서 드러난 특징 (후속 튜닝 참고)

- 보컬 팝 곡끼리는 `instrumentalness(≈0)`, `speechiness(≈0.03)`, `liveness(≈0.10)`, `loudness(≈0.90)` 4개 차원이 거의 같게 고정되어 있는데 9차원 동일 가중치로 `sqrt(9) = 3`으로 나누므로, `energy`가 `0.81 → 0.32`, `acousticness`가 `0.05 → 0.77`로 크게 다른 `I Should Be a Bird`도 `similarity = 0.7017`로 `"비슷"` 판정을 받고, `Crazy for You`(`energy -0.29`, `acousticness +0.39`)도 `0.8320`으로 `"매우 비슷"` 판정을 받는다.
