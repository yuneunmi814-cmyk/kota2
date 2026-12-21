// 공공 API 호출 공통 — 쿼터 소진을 '정상처럼 보이는 빈 응답'으로 넘기지 않는다.
//
// TourAPI는 일일 한도를 넘기면 200 OK로 XML 오류나 JSON 게이트 봉투(코드 22)를 준다.
// 이걸 빈 결과로 처리하면 그날 수집이 0건인데 성공한 것처럼 보인다(이전에 실제로 겪었다).

export class QuotaError extends Error {}

// 공공데이터포털은 해외(GitHub Actions) 접속이 가끔 끊긴다 — 2026-12-14 'other side closed',
// 12-21 'Connect Timeout'. 연결 단계 오류와 5xx만 잠깐 쉬고 다시 부른다. 쿼터 오류는 재시도하지 않는다.
const RETRY_WAITS_MS = [3_000, 10_000, 30_000]

async function fetchText(url: string, headers?: Record<string, string>): Promise<{ res: Response; text: string }> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
      if (res.status >= 500 && attempt < RETRY_WAITS_MS.length) {
        await sleep(RETRY_WAITS_MS[attempt] ?? 0)
        continue
      }
      return { res, text: await res.text() }
    } catch (e) {
      if (attempt >= RETRY_WAITS_MS.length) throw e
      const host = (() => { try { return new URL(url).host } catch { return '?' } })()
      console.warn(`   ↻ ${host} 연결 실패, ${(RETRY_WAITS_MS[attempt] ?? 0) / 1000}초 후 재시도 (${attempt + 1}/${RETRY_WAITS_MS.length}): ${(e as Error).message}`)
      await sleep(RETRY_WAITS_MS[attempt] ?? 0)
    }
  }
}

export async function getJson<T>(url: string, opts: { headers?: Record<string, string> } = {}): Promise<T> {
  const { res, text } = await fetchText(url, opts.headers)
  if (text.trimStart().startsWith('<')) {
    // XML 오류 봉투 — 서비스키 오류·쿼터 소진
    const code = text.match(/<returnReasonCode>(\d+)<\/returnReasonCode>/)?.[1]
    const msg = text.match(/<returnAuthMsg>([^<]+)</)?.[1] ?? text.match(/<errMsg>([^<]+)</)?.[1] ?? ''
    if (code === '22' || /LIMITED/i.test(msg)) throw new QuotaError(`쿼터 소진: ${msg}`)
    throw new Error(`XML 오류 응답 (${code ?? res.status}): ${msg || text.slice(0, 120)}`)
  }
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch {
    throw new Error(`JSON 아님 (${res.status}): ${text.slice(0, 120)}`)
  }
  // JSON 게이트 봉투 — { OpenAPI_ServiceResponse: { cmmMsgHeader: { returnReasonCode: '22' } } }
  const gate = (j as { OpenAPI_ServiceResponse?: { cmmMsgHeader?: { returnReasonCode?: string; errMsg?: string } } })
    .OpenAPI_ServiceResponse?.cmmMsgHeader
  if (gate) {
    if (gate.returnReasonCode === '22') throw new QuotaError(`쿼터 소진: ${gate.errMsg ?? ''}`)
    throw new Error(`게이트 오류 (${gate.returnReasonCode}): ${gate.errMsg ?? ''}`)
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`)
  return j as T
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function serviceKey(): string {
  const k = process.env.TOURAPI_SERVICE_KEY
  if (!k) throw new Error('TOURAPI_SERVICE_KEY 없음 — pipeline/.env 확인')
  return k
}

/** YYYYMMDD → YYYY-MM-DD */
export const ymd = (s?: string | null) =>
  s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : (s ?? '')

/** 오늘(KST) YYYY-MM-DD */
export const todayKst = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
