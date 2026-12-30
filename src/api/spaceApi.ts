import service from '@/utils/req'
import { createCache, TWO_HOURS } from '@/utils/cache'
import { parseTLE, type SatelliteTLEItem } from '@/api/satelliteMath'

export interface IssObject {
  id: string
  latitude: number // 纬度（度）
  longitude: number // 经度（度）
  altitude: number // 高度（km）
  velocity: number // 速度（km/s）
  timestamp: number // Unix 时间戳
}

export interface ApodResult {
  copyright: string
  date: string
  explanation: string
  hdurl: string
  media_type: string
  service_version: string
  title: string
  url: string
}

export interface NeoObject {
  id: string
  name: string
  diameterMin: number // 最小直径（km）
  diameterMax: number // 最大直径（km）
  isHazardous: boolean // 是否为危险物体
  velocity: number // 速度（km/s）
  diameter: number // 直径（km）
  approachDate: string // 接近日期（YYYY-MM-DD）
  missDistance: number //  missDistance（km）
}

export interface NeoFeedResult {
  element_count: number
  near_earth_objects: Record<string, NeoObject[]> // key 为日期字符串
}

// ---------- 本地缓存实例（统一 2 小时过期） ----------

/** 卫星 TLE 本地缓存 */
export const satelliteCache = createCache<SatelliteTLEItem[]>({
  key: 'satellite_tle_cache',
  expireMs: TWO_HOURS,
})

/** 近地天体（NEO）本地缓存 */
export const neoCache = createCache<NeoFeedResult>({
  key: 'neo_feed_cache',
  expireMs: TWO_HOURS,
})

export function getAbodApi() {
  return service.get<ApodResult>(
    `https://api.nasa.gov/planetary/apod?api_key=kdNByiisU1SgmjkvJIZtrHd2izIh1DkPcgSfHk0E`,
    {
      params: {
        date: new Date().toISOString().substring(0, 10),
      },
    },
  )
}

export function getNeoFeedApi() {
  const le = service.get<NeoFeedResult>('https://api.nasa.gov/neo/rest/v1/feed', {
    params: {
      start_date: new Date().toISOString().substring(0, 10),
      api_key: 'kdNByiisU1SgmjkvJIZtrHd2izIh1DkPcgSfHk0E',
    },
  })
  return le
}

/** 近地天体数据（带 2 小时本地缓存） */
export function getNeoFeedWithCache() {
  return neoCache.getOrFetch(async () => {
    const res = await getNeoFeedApi()
    return res.data
  })
}

export interface TleItem {
  name: string
  line1: string
  line2: string
}

// // 解析celestrak tle文本为数组
// function parseTleText(rawText: string): TleItem[] {
//   const lines = rawText.split(/\r?\n/).filter((item) => item.trim())
//   // 每 3 行一组：卫星名 / L1 / L2，下标访问前先判空
//   const res: TleItem[] = []

//   for (let i = 0; i < lines.length; i += 3) {
//     //判断是否为空行
//     if (!lines[i + 1] || !lines[i + 2]) break
//     const name = lines[i]?.trim() || ''
//     const line1 = lines[i + 1]?.trim() || ''
//     const line2 = lines[i + 2]?.trim() || ''
//     res.push({ name, line1, line2 })
//   }
//   return res
// }

export function getCelestrakTleApi(group = 'visual') {
  return service.get<string>(
    `https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=tle`,
    {
      responseType: 'text',
      timeout: 20000,
    },
  )
}

// Celestrak 接口不稳定：偶尔返回空数据或超时，所以带重试 + 备用分组兜底
async function fetchTleWithRetry() {
  // 优先读随站点发布的 TLE 快照（构建时下载，同源无跨域/地区访问问题）
  try {
    const res = await service.get<string>(`${import.meta.env.BASE_URL}tle/visual.txt`, {
      responseType: 'text',
      timeout: 20000,
    })
    const satList = parseTLE(res.data || '')
    if (satList.length > 0) {
      return satList.map((item) => ({
        name: item.name,
        noradId: item.noradId,
        line1: item.line1,
        line2: item.line2,
        satrec: item.satrec,
      }))
    }
  } catch {
    // 快照不可用时继续走 Celestrak 直连
  }
  const groups = ['visual', 'visual', 'stations']
  let lastError: unknown = null
  for (const group of groups) {
    try {
      const res = await getCelestrakTleApi(group)
      const satList = parseTLE(res.data || '')
      if (satList.length > 0) {
        // 只保留需要的字段（satrec 也保留，供轨道推演使用）
        return satList.map((item) => ({
          name: item.name,
          noradId: item.noradId,
          line1: item.line1,
          line2: item.line2,
          satrec: item.satrec,
        }))
      }
      lastError = new Error(`Celestrak 返回空数据 (GROUP=${group})`)
    } catch (err) {
      lastError = err
    }
    // 稍等一下再重试，避免连打接口
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  throw lastError ?? new Error('卫星数据加载失败')
}

export async function getSatelliteTleWithCache() {
  const cached = satelliteCache.get()
  // 缓存未过期且非空：直接用本地数据
  if (!satelliteCache.isExpired() && cached && cached.length > 0) {
    return cached
  }
  try {
    const data = await fetchTleWithRetry()
    // 只有拿到真实数据才写入缓存，空数据绝不缓存
    if (data.length > 0) satelliteCache.set(data)
    return data
  } catch (err) {
    console.error('卫星数据加载失败，使用旧缓存兜底：', err)
    // 接口全挂时退回旧缓存（哪怕已过期），没有缓存才返回空数组
    return cached ?? []
  }
}

export async function getIssPosition() {
  return service.get<IssObject>('https://api.wheretheiss.at/v1/satellites/25544')
}

// export interface SsaTleItem {
//   INTLDES: string
//   OBJECT_NAME: string
//   OBJECT_TYPE: string
//   TLE_LINE1: string
//   TLE_LINE2: string
// }

// export function getSsaTleApi() {
//   return service.get<SsaTleItem[]>('/ssa/TLE.json', {
//     baseURL: '', // 走 vite 代理路径
//   })
// }
