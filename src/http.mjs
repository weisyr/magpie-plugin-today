// Today AI · HTTP 客户端（双端参数化：todayai.cn / today.ai）
//
// 端点（国内站与国际站一致，仅主机与登录方式不同）：
//   POST {api}/ws-ticket                       → { ticket }（+ x-websocket-url）
//   POST {api}/registry/devices                → { device:{ id }, created }
//   GET  {api}/v1/users/me                     → 身份
//   GET  {api}/v1/users/me/protocol-capabilities → mainConversationId / 协议版本
//   GET  {api}/v1/config                       → AppConfig（defaultAvatars 形象资源）
//   GET  {api}/v1/pricing/status               → 套餐 + 额度 + v1 modelOptions（兜底）
//   GET  {api}/v1/pricing/resets               → 重置窗口
//   PUT  {api}/v1/pricing/model-option         → { optionId } v1 切档（兜底）
//   GET  {api}/v1/model-services/catalog       → v2 模型服务官方/自定义目录
//   GET  {api}/v1/model-services/selection     → v2 当前选中模型
//   PUT  {api}/v1/model-services/selection     → { optionId, providerId? } v2 切档
//   GET  {api}/v1/model-services/custom-models/configs → 用户已配置的自定义模型
//   POST {api}/v1/messages                     → canonical 消息追加
//   GET  {api}/v1/conversations/messages       → 历史/增量
//   POST {api}/v1/files                        → 附件上传
//   GET  {api}/v1/files/{id}/download          → 产物下载（带登录态，候选端点之一）
//   POST {web|auth}/api/token                  → Cookie 换 Bearer（国际站优先 auth.today.ai）
//   POST {auth}/api/auth/phone-number/send-otp → 国内站短信发码
//   POST {auth}/api/auth/phone-number/verify   → 国内站短信校验（字段名：code）
//   POST {auth}/api/auth/email-otp/send-verification-otp → 国际站邮箱发码
//   POST {auth}/api/auth/sign-in/email-otp     → 国际站邮箱校验（字段名：otp）

import {
  APP_VERSION,
  CLIENT_CAPABILITIES,
  CLIENT_PLATFORM,
  MODEL_SERVICES_CAPABILITIES,
  resolveSite,
  SITES,
} from "./sites.mjs"
import { cookieFromSetCookies, jwtExpiryMs } from "./pure.mjs"

export class TodayApiError extends Error {
  constructor(message, { status = 0, code = "", phase = "", retryAfter = "" } = {}) {
    super(message)
    this.name = "TodayApiError"
    this.status = status
    this.code = code
    this.phase = phase
    if (retryAfter) this.retryAfter = retryAfter
  }
}

/** 401/403 说明登录态失效 —— 上层据此把账号标成 expired */
export function isAuthFailure(error) {
  if (!error) return false
  if (error.status === 401 || error.status === 403) return true
  const m = String(error.message ?? "")
  return /unauthorized|401|invalid token|token expired|login required|未登录/i.test(m)
}

function clientHeaders(site, token, deviceId, { json = false, capabilities = CLIENT_CAPABILITIES } = {}) {
  const h = {
    accept: "application/json",
    "accept-language": site.acceptLanguage || "zh-CN,zh;q=0.9,en;q=0.8",
    "x-app-version": APP_VERSION,
    "x-client-capabilities": capabilities,
    "x-client-platform": CLIENT_PLATFORM,
    "x-device-id": deviceId,
    "x-timezone": site.timezone || "Asia/Shanghai",
    "user-agent": `TodayDesktop/1.24.0 (${CLIENT_PLATFORM})`,
  }
  if (token) h.authorization = `Bearer ${token}`
  if (json) h["content-type"] = "application/json"
  return h
}

async function readJson(response) {
  const text = await response.text().catch(() => "")
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return { rawText: text.slice(0, 400) }
  }
}

function envelopeError(payload, status) {
  const code = String(payload?.code ?? payload?.error?.code ?? "")
  const message = String(payload?.message ?? payload?.error?.message ?? payload?.error ?? "").trim()
  return new TodayApiError(message || `HTTP ${status}`, { status, code })
}

async function requestJson(
  url,
  { site, method = "GET", token, deviceId, body, signal, phase = "", capabilities = CLIENT_CAPABILITIES } = {},
) {
  let response
  try {
    response = await fetch(url, {
      method,
      headers: clientHeaders(site, token, deviceId, { json: body !== undefined, capabilities }),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new TodayApiError(`${phase || method} 请求失败：${error?.message ?? error}`, { phase })
  }
  const payload = await readJson(response)
  const retryAfter = response.headers?.get?.("retry-after") || ""
  if (!response.ok) {
    const err = envelopeError(payload, response.status)
    err.phase = phase
    if (retryAfter) err.retryAfter = retryAfter
    throw err
  }
  if (payload && payload.success === false) {
    const err = envelopeError(payload, response.status)
    err.phase = phase
    if (retryAfter) err.retryAfter = retryAfter
    throw err
  }
  return payload
}

function extractSessionCookie(response, payload) {
  const cookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie")]
        : []
  let cookie = cookieFromSetCookies(cookies)
  if (!cookie) {
    const bodyToken = payload?.token ?? payload?.data?.token
    if (typeof bodyToken === "string" && bodyToken) {
      cookie = `better-auth.session_token=${bodyToken}`
    }
  }
  return cookie
}

// ── 登录与换票 ────────────────────────────────────────────────────────

/**
 * Cookie → Bearer JWT。
 *
 * 国内站先试 todayai.cn/api/token 再试 auth.todayai.cn/api/token；
 * 国际站先试 auth.today.ai/api/token 再试 today.ai/api/token（实测 today.ai/api/token 会回 409/1001）。
 */
export async function exchangeToken(cookie, { site = SITES.cn, overrides, signal } = {}) {
  const s = resolveSite(site, overrides)
  const jar = String(cookie ?? "").trim()
  if (!jar) throw new TodayApiError("没有会话 cookie", { phase: "token" })
  const body = JSON.stringify({ audience: s.audience, expiresIn: 3600 })
  let last = null
  for (const url of s.tokenUrls) {
    let response
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "accept-language": s.acceptLanguage,
          origin: s.webBase,
          cookie: jar,
        },
        body,
        signal,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      last = new TodayApiError(`换取 token 失败：${error?.message ?? error}`, { phase: "token" })
      continue
    }
    const payload = await readJson(response)
    if (response.status === 401 || response.status === 403) {
      last = new TodayApiError("会话 cookie 已失效，请重新登录", { status: response.status, phase: "token" })
      continue
    }
    if (!response.ok) {
      last = envelopeError(payload, response.status)
      last.phase = "token"
      continue
    }
    const token = payload?.token ?? payload?.data?.token
    if (typeof token !== "string" || !token) {
      last = new TodayApiError("token 响应里没有 token", { phase: "token" })
      continue
    }
    const expiresAt = Date.parse(payload?.expiresAt ?? payload?.data?.expiresAt ?? "")
    return {
      token,
      expires: Number.isFinite(expiresAt) ? expiresAt : (jwtExpiryMs(token) ?? Date.now() + 3600_000),
    }
  }
  throw last ?? new TodayApiError("换取 token 失败", { phase: "token" })
}

/** 国内站手机号验证码：发码 */
export async function sendPhoneOtp(phoneNumber, { site = SITES.cn, overrides, signal } = {}) {
  const s = resolveSite(site, overrides)
  let response
  try {
    response = await fetch(`${s.authBase}/api/auth/phone-number/send-otp`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        origin: s.webBase,
        referer: `${s.webBase}/login`,
        "user-agent": `TodayDesktop/1.24.0 (${CLIENT_PLATFORM})`,
      },
      body: JSON.stringify({ phoneNumber }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new TodayApiError(`发验证码失败：${error?.message ?? error}`, { phase: "send-otp" })
  }
  const payload = await readJson(response)
  if (!response.ok) {
    const message = String(payload?.message ?? `HTTP ${response.status}`)
    const code = String(payload?.code ?? "")
    const friendly =
      code === "INVALID_PHONE_NUMBER" ? `这个号码 Today 不接受（${message}）` : message
    throw new TodayApiError(`发验证码失败：${friendly}${code ? `（${code}）` : ""}`, {
      status: response.status,
      code,
      phase: "send-otp",
    })
  }
  return payload
}

/** 国内站手机号验证码：校验（字段名必须为 code） */
export async function verifyPhoneOtp(phoneNumber, code, { site = SITES.cn, overrides, signal } = {}) {
  const s = resolveSite(site, overrides)
  let response
  try {
    response = await fetch(`${s.authBase}/api/auth/phone-number/verify`, {
      method: "POST",
      redirect: "manual",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        origin: s.webBase,
        referer: `${s.webBase}/login`,
        "user-agent": `TodayDesktop/1.24.0 (${CLIENT_PLATFORM})`,
      },
      body: JSON.stringify({ phoneNumber, code: String(code ?? "").trim() }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new TodayApiError(`验证码校验失败：${error?.message ?? error}`, { phase: "verify-otp" })
  }

  const payload = await readJson(response)
  if (response.status >= 400) {
    const message = String(payload?.message ?? payload?.error?.message ?? `HTTP ${response.status}`)
    const codeText = String(payload?.code ?? "")
    throw new TodayApiError(`验证码没通过：${message}${codeText ? `（${codeText}）` : ""}`, {
      status: response.status,
      code: codeText,
      phase: "verify-otp",
    })
  }

  const cookie = extractSessionCookie(response, payload)
  if (!cookie) {
    const sample = JSON.stringify(payload ?? {}).slice(0, 200)
    throw new TodayApiError(`验证码通过了，但响应里没有会话 cookie：${sample}`, {
      status: response.status,
      phase: "verify-otp",
    })
  }
  return { cookie, payload }
}

/** 国际站邮箱验证码：发码 */
export async function sendEmailOtp(email, { site = SITES.global, overrides, signal } = {}) {
  const s = resolveSite(site, overrides)
  let response
  try {
    response = await fetch(`${s.authBase}/api/auth/email-otp/send-verification-otp`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        origin: s.webBase,
        referer: `${s.webBase}/login`,
        "user-agent": `TodayDesktop/1.24.0 (${CLIENT_PLATFORM})`,
      },
      body: JSON.stringify({ email, type: "sign-in" }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new TodayApiError(`发邮箱验证码失败：${error?.message ?? error}`, { phase: "send-email-otp" })
  }
  const payload = await readJson(response)
  if (!response.ok) {
    const message = String(payload?.message ?? `HTTP ${response.status}`)
    const code = String(payload?.code ?? "")
    throw new TodayApiError(`发邮箱验证码失败：${message}${code ? `（${code}）` : ""}`, {
      status: response.status,
      code,
      phase: "send-email-otp",
    })
  }
  return payload
}

/** 国际站邮箱验证码：校验（better-auth email-otp 插件字段名为 otp） */
export async function verifyEmailOtp(email, otp, { site = SITES.global, overrides, signal } = {}) {
  const s = resolveSite(site, overrides)
  let response
  try {
    response = await fetch(`${s.authBase}/api/auth/sign-in/email-otp`, {
      method: "POST",
      redirect: "manual",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        origin: s.webBase,
        referer: `${s.webBase}/login`,
        "user-agent": `TodayDesktop/1.24.0 (${CLIENT_PLATFORM})`,
      },
      body: JSON.stringify({ email, otp: String(otp ?? "").trim() }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new TodayApiError(`邮箱验证码校验失败：${error?.message ?? error}`, { phase: "verify-email-otp" })
  }

  const payload = await readJson(response)
  if (response.status >= 400) {
    const message = String(payload?.message ?? payload?.error?.message ?? `HTTP ${response.status}`)
    const codeText = String(payload?.code ?? "")
    throw new TodayApiError(`验证码没通过：${message}${codeText ? `（${codeText}）` : ""}`, {
      status: response.status,
      code: codeText,
      phase: "verify-email-otp",
    })
  }

  const cookie = extractSessionCookie(response, payload)
  if (!cookie) {
    const sample = JSON.stringify(payload ?? {}).slice(0, 200)
    throw new TodayApiError(`验证码通过了，但响应里没有会话 cookie：${sample}`, {
      status: response.status,
      phase: "verify-email-otp",
    })
  }
  return { cookie, payload }
}

// ── 设备注册 ──────────────────────────────────────────────────────────

export async function registerDevice({ site = SITES.cn, overrides, token, deviceId, clientMachineId, platform = "macOS", signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/registry/devices`, {
    site: s,
    method: "POST",
    token,
    deviceId,
    body: {
      name: "Today Web",
      clientPlatform: CLIENT_PLATFORM,
      clientType: "web-dashboard",
      platform,
      version: APP_VERSION,
      notificationEnabled: false,
      clientMachineId,
    },
    signal,
    phase: "register-device",
  })
  const id = payload?.device?.id ?? payload?.data?.device?.id
  if (typeof id !== "string" || !id) {
    throw new TodayApiError("设备注册响应里没有 device.id", { phase: "register-device" })
  }
  return { id, created: payload?.created === true }
}

const registeredDevices = new Map()

export async function ensureRegisteredDevice({ site = SITES.cn, overrides, token, deviceId, signal }) {
  if (!deviceId || !/^web_/.test(deviceId)) return deviceId
  const s = resolveSite(site, overrides)
  const key = `${s.apiBase}\n${token}\n${deviceId}`
  const hit = registeredDevices.get(key)
  if (hit) return hit
  const { id } = await registerDevice({ site: s, token, deviceId, clientMachineId: deviceId, signal })
  registeredDevices.set(key, id)
  return id
}

export function resetRegisteredDevices() {
  registeredDevices.clear()
}

// ── 账号与能力 ────────────────────────────────────────────────────────

export async function fetchMe({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/v1/users/me`, { site: s, token, deviceId, signal, phase: "me" })
  const data = payload?.data ?? payload ?? {}
  return {
    id: String(data.id ?? ""),
    name: String(data.preferredName ?? data.name ?? ""),
    email: String(data?.account?.email ?? data.email ?? ""),
    avatarUrl: String(data.avatarUrl ?? ""),
  }
}

/** App 配置：defaultAvatars 等（形象动画 URL 列表，需登录态） */
export async function fetchAppConfig({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/v1/config`, { site: s, token, deviceId, signal, phase: "config" })
  return payload?.data ?? payload ?? {}
}

export async function fetchCapabilities({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/v1/users/me/protocol-capabilities`, {
    site: s,
    token,
    deviceId,
    signal,
    phase: "capabilities",
  })
  const data = payload?.data ?? payload ?? {}
  const caps = data.messageCapabilities ?? data
  return {
    messageProtocolVersion: String(caps.messageProtocolVersion ?? "canonical-v1"),
    mainConversationId: String(caps.mainConversationId ?? caps.conversationId ?? ""),
    authSubject: String(caps.authSubject ?? ""),
    supportsLongPoll: caps.supportsLongPoll === true,
    longPollWaitMaxMs: Number(caps.longPollWaitMaxMs) || 0,
  }
}

// ── 套餐 / 额度 / 模型档位 ────────────────────────────────────────────

export async function fetchPricingStatus({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/v1/pricing/status`, {
    site: s,
    token,
    deviceId,
    signal,
    phase: "pricing",
  })
  return payload?.data?.status ?? payload?.data ?? payload ?? {}
}

export async function fetchPricingResets({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  try {
    const payload = await requestJson(`${s.apiBase}/v1/pricing/resets`, { site: s, token, deviceId, signal, phase: "resets" })
    return payload?.data ?? payload ?? null
  } catch {
    return null
  }
}

export async function putModelOption({ site = SITES.cn, overrides, token, deviceId, optionId, signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/v1/pricing/model-option`, {
    site: s,
    method: "PUT",
    token,
    deviceId,
    body: { optionId },
    signal,
    phase: "model-option",
  })
  return payload?.data ?? payload ?? null
}

/** v2 模型服务目录：GET /v1/model-services/catalog */
export async function fetchModelServicesCatalog({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/v1/model-services/catalog`, {
    site: s,
    token,
    deviceId,
    signal,
    phase: "model-services-catalog",
    capabilities: MODEL_SERVICES_CAPABILITIES,
  })
  return payload?.data ?? payload ?? null
}

/** v2 当前选中模型：GET /v1/model-services/selection */
export async function fetchModelServicesSelection({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  const payload = await requestJson(`${s.apiBase}/v1/model-services/selection`, {
    site: s,
    token,
    deviceId,
    signal,
    phase: "model-services-selection",
    capabilities: MODEL_SERVICES_CAPABILITIES,
  })
  return payload?.data ?? payload ?? null
}

/** v2 自定义模型配置列表（分页拉取，最多 5 页）：GET /v1/model-services/custom-models/configs */
export async function fetchCustomModelConfigs({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  const items = []
  const seen = new Set()
  let cursor = null
  for (let page = 0; page < 5; page += 1) {
    const params = new URLSearchParams({ limit: "20" })
    if (cursor) params.set("cursor", cursor)
    const payload = await requestJson(`${s.apiBase}/v1/model-services/custom-models/configs?${params.toString()}`, {
      site: s,
      token,
      deviceId,
      signal,
      phase: "model-services-custom",
      capabilities: MODEL_SERVICES_CAPABILITIES,
    })
    const data = payload?.data ?? payload ?? {}
    if (Array.isArray(data.items)) items.push(...data.items)
    const paging = data.paging ?? {}
    if (!paging.hasMore || !paging.nextCursor || seen.has(paging.nextCursor)) break
    seen.add(paging.nextCursor)
    cursor = paging.nextCursor
  }
  return items
}

/** v2 切换模型：PUT /v1/model-services/selection */
export async function putModelServiceSelection({
  site = SITES.cn,
  overrides,
  token,
  deviceId,
  optionId,
  providerId = "",
  signal,
}) {
  const s = resolveSite(site, overrides)
  const body = providerId ? { optionId, providerId } : { optionId }
  const payload = await requestJson(`${s.apiBase}/v1/model-services/selection`, {
    site: s,
    method: "PUT",
    token,
    deviceId,
    body,
    signal,
    phase: "model-services-select",
    capabilities: MODEL_SERVICES_CAPABILITIES,
  })
  return payload?.data ?? payload ?? null
}

/**
 * 统一切档：
 * - 当目录来自 v2 model-services（或未知来源）时，优先 PUT /v1/model-services/selection，
 *   若服务端不支持（404/405/501）回退到 PUT /v1/pricing/model-option；
 * - 当目录来自 v1 pricing/status 时，优先 PUT /v1/pricing/model-option，
 *   若服务端拒绝（400/404/405/422/501）再尝试 PUT /v1/model-services/selection。
 */
export async function selectModelOption({
  site = SITES.cn,
  overrides,
  token,
  deviceId,
  optionId,
  providerId = "",
  source = "model-services",
  signal,
}) {
  if (source === "pricing") {
    try {
      return await putModelOption({ site, overrides, token, deviceId, optionId, signal })
    } catch (error) {
      const status = Number(error?.status) || 0
      if (![400, 404, 405, 422, 501].includes(status)) throw error
      return await putModelServiceSelection({ site, overrides, token, deviceId, optionId, providerId, signal })
    }
  }
  try {
    return await putModelServiceSelection({ site, overrides, token, deviceId, optionId, providerId, signal })
  } catch (error) {
    const status = Number(error?.status) || 0
    if (![404, 405, 501].includes(status)) throw error
    return await putModelOption({ site, overrides, token, deviceId, optionId, signal })
  }
}

// ── 会话 ──────────────────────────────────────────────────────────────

export async function appendMessage({
  site = SITES.cn,
  overrides,
  token,
  deviceId,
  clientMessageId,
  body,
  isMainChat = true,
  conversationId,
  taskId,
  target,
  signal,
}) {
  const s = resolveSite(site, overrides)
  let request
  if (target) {
    request = { clientMessageId, body, target }
  } else if (isMainChat) {
    request = { isMainChat: true, clientMessageId, body }
  } else {
    request = { isMainChat: false, conversationId, ...(taskId ? { taskId } : {}), clientMessageId, body }
  }

  const payload = await requestJson(`${s.apiBase}/v1/messages`, {
    site: s,
    method: "POST",
    token,
    deviceId,
    body: request,
    signal,
    phase: "append",
  })
  const message = payload?.data?.canonicalMessage ?? payload?.canonicalMessage ?? null
  return { message, payload }
}

export async function fetchHistory({
  site = SITES.cn,
  overrides,
  token,
  deviceId,
  conversationId,
  after,
  before,
  limit = 50,
  signal,
}) {
  const s = resolveSite(site, overrides)
  const params = new URLSearchParams()
  params.set("conversationId", conversationId)
  if (after) params.set("after", after)
  if (before) params.set("before", before)
  if (limit) params.set("limit", String(limit))
  const payload = await requestJson(`${s.apiBase}/v1/conversations/messages?${params.toString()}`, {
    site: s,
    token,
    deviceId,
    signal,
    phase: "history",
  })
  const data = payload?.data ?? payload ?? {}
  const items = Array.isArray(data.items) ? data.items : Array.isArray(data.messages) ? data.messages : []
  const paging = data.paging ?? {}
  return {
    items,
    nextCursor: paging.nextCursor ?? null,
    hasMore: paging.hasMore === true,
  }
}

// ── 附件 ──────────────────────────────────────────────────────────────

export async function uploadFile({
  site = SITES.cn,
  overrides,
  token,
  deviceId,
  data,
  filename,
  mimeType,
  source = "chat",
  signal,
}) {
  const s = resolveSite(site, overrides)
  const form = new FormData()
  form.append("file", new Blob([data], { type: mimeType || "application/octet-stream" }), filename)
  form.append("source", source)
  form.append("purpose", "chat_attachment")
  let response
  try {
    response = await fetch(`${s.apiBase}/v1/files`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "x-app-version": APP_VERSION,
        "x-client-platform": CLIENT_PLATFORM,
        "x-device-id": deviceId,
        authorization: `Bearer ${token}`,
      },
      body: form,
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new TodayApiError(`上传失败：${error?.message ?? error}`, { phase: "upload" })
  }
  const payload = await readJson(response)
  if (!response.ok) {
    const err = envelopeError(payload, response.status)
    err.phase = "upload"
    throw err
  }
  const file = payload?.file ?? payload?.data?.file
  if (!file?.id || !file?.fileRef?.fileId) {
    throw new TodayApiError("上传响应里没有 file.id / fileRef", { phase: "upload" })
  }
  return file
}

export function uploadedFileOf(file) {
  const type = file.type === "pdf" ? "file" : file.type || "file"
  return {
    id: file.id,
    url: file.url,
    fileRef: { fileId: file.fileRef.fileId, versionId: file.fileRef.versionId },
    ...(file.path ? { path: file.path } : {}),
    ...(file.storagePath ? { storagePath: file.storagePath } : {}),
    downloadUrl: file.downloadUrl ?? file.url,
    filename: file.filename,
    mimeType: file.mimeType,
    size: Number(file.size) || 0,
    type,
    ...(Number.isFinite(file.width) ? { width: file.width } : {}),
    ...(Number.isFinite(file.height) ? { height: file.height } : {}),
    ...(file.source ? { source: file.source } : {}),
  }
}

export async function fetchWsTicket({ site = SITES.cn, overrides, token, deviceId, signal }) {
  const s = resolveSite(site, overrides)
  let response
  try {
    response = await fetch(`${s.apiBase}/ws-ticket`, {
      method: "POST",
      headers: clientHeaders(s, token, deviceId, { json: false }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new TodayApiError(`ws-ticket 失败：${error?.message ?? error}`, { phase: "ws-ticket" })
  }
  const payload = await readJson(response)
  if (!response.ok) {
    const err = envelopeError(payload, response.status)
    err.phase = "ws-ticket"
    throw err
  }
  const ticket = payload?.ticket ?? payload?.data?.ticket
  if (typeof ticket !== "string" || !ticket) {
    throw new TodayApiError("ws-ticket 响应里没有 ticket", { phase: "ws-ticket" })
  }
  const overrideUrl = response.headers.get("x-websocket-url")?.trim() || ""
  return { ticket, webSocketUrl: overrideUrl }
}



const MIME_EXT = {"application/pdf":"pdf","application/zip":"zip","application/x-zip-compressed":"zip","application/vnd.openxmlformats-officedocument.wordprocessingml.document":"docx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"xlsx","application/vnd.openxmlformats-officedocument.presentationml.presentation":"pptx","application/msword":"doc","application/vnd.ms-excel":"xls","application/vnd.ms-powerpoint":"ppt","video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm","audio/mpeg":"mp3","audio/wav":"wav","audio/x-wav":"wav","audio/mp4":"m4a","audio/ogg":"ogg","text/csv":"csv","text/plain":"txt","text/markdown":"md","application/json":"json","text/html":"html","image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif","application/gzip":"gz","application/x-7z-compressed":"7z","application/vnd.rar":"rar"}
function sniffMime(buf){
  const h=buf.subarray(0,16); const ascii=h.toString("latin1")
  if(ascii.startsWith("%PDF-"))return"application/pdf"
  if(h[0]===0x50&&h[1]===0x4b&&(h[2]===3||h[2]===5||h[2]===7))return"application/zip"
  if(h[0]===0x89&&ascii.slice(1,4)==="PNG")return"image/png"
  if(h[0]===0xff&&h[1]===0xd8)return"image/jpeg"
  if(ascii.startsWith("GIF8"))return"image/gif"
  if(ascii.startsWith("RIFF")&&ascii.slice(8,12)==="WEBP")return"image/webp"
  if(ascii.startsWith("RIFF")&&ascii.slice(8,12)==="WAVE")return"audio/wav"
  if(ascii.slice(4,8)==="ftyp")return"video/mp4"
  if(ascii.startsWith("ID3")||(h[0]===0xff&&(h[1]&0xe0)===0xe0))return"audio/mpeg"
  if(h[0]===0x1f&&h[1]===0x8b)return"application/gzip"
  if(ascii.startsWith("7z\xbc\xaf"))return"application/x-7z-compressed"
  if(ascii.startsWith("Rar!"))return"application/vnd.rar"
  return""
}
function dispositionFilename(v){
  const s=String(v??""); let m=s.match(/filename\*=UTF-8''([^;]+)/i)||s.match(/filename="?([^";]+)"?/i)
  if(!m)return""; try{return decodeURIComponent(m[1].trim())}catch{return m[1].trim()}
}

const ARTIFACT_MAX_BYTES = { image: 8 * 1024 * 1024, file: 16 * 1024 * 1024 }

function isTodayHost(hostname, site) {
  const h = String(hostname ?? "").toLowerCase()
  if (h === site.host || h.endsWith(`.${site.host}`)) return true
  for (const base of [site.apiBase, site.webBase]) {
    try { if (new URL(base).hostname.toLowerCase() === h) return true } catch {}
  }
  return false
}

/** 产物下载候选地址。APK 证据：Artifact(storagePath=…) + prod.artifactsUrl=
 * https://artifacts.todayai.cn（国际 artifacts.today.ai），app 按 artifacts 域名+
 * storagePath 直接下载；/v1/files/{id}/download 并非 app 路由，仅作兜底。 */
export function artifactDownloadCandidates(artifact, site) {
  const s = resolveSite(site)
  const out = []
  const push = (u) => { if (u && !out.includes(u)) out.push(u) }
  const relPaths = [artifact?.storagePath, artifact?.path].filter(Boolean)
  for (const rel of relPaths) {
    if (/^https?:\/\//i.test(rel)) { push(rel); continue }
    try { push(new URL(rel.replace(/^\//, ""), `${s.artifactsBase}/`).href) } catch {}
  }
  if (/^https?:\/\//i.test(artifact?.url ?? "")) {
    push(artifact.url)
    // 原 URL 若在 api/web 域名下且路径像 storagePath，换 artifacts 域名再试
    try {
      const u = new URL(artifact.url)
      if (u.hostname !== new URL(s.artifactsBase).hostname && u.pathname.length > 1) {
        push(`${s.artifactsBase}${u.pathname}`)
      }
    } catch {}
  }
  const ids = [artifact?.fileId, artifact?.id, artifact?.versionId].filter(Boolean)
  for (const id of ids) {
    const enc = encodeURIComponent(id)
    push(`${s.apiBase}/v1/files/${enc}/download`)
    if (artifact?.versionId && id !== artifact.versionId) {
      push(`${s.apiBase}/v1/files/${enc}/download?versionId=${encodeURIComponent(artifact.versionId)}`)
    }
    push(`${s.apiBase}/v1/files/${enc}/content`)
  }
  for (const rel of relPaths) {
    if (/^https?:\/\//i.test(rel)) continue
    try { push(new URL(rel, `${s.apiBase}/`).href) } catch {}
    try { push(new URL(rel, `${s.webBase}/`).href) } catch {}
  }
  return out
}

/** 非图片产物的 https 直链：DSH 点 data URL 视频/大文件没反应，改给原始直链。
 * 优先 artifacts 域名+storagePath，其次原 https URL，再次原路径换 artifacts 域名。 */
export function directArtifactUrl(artifact, site) {
  const s = resolveSite(site)
  const candidates = artifactDownloadCandidates(artifact, s)
  const artifactsHost = (() => { try { return new URL(s.artifactsBase).hostname } catch { return "" } })()
  const https = candidates.filter((u) => /^https:\/\//i.test(u))
  const onArtifacts = https.find((u) => { try { return new URL(u).hostname === artifactsHost } catch { return false } })
  if (onArtifacts) return onArtifacts
  if (/^https:\/\//i.test(artifact?.url ?? "")) return artifact.url
  return https.find((u) => !u.includes("/v1/files/") || /\.[a-z0-9]{1,10}($|\?)/i.test(u)) ?? ""
}

/** share-links 换公开链接：POST /v1/files/share-links {path}（APK FileShareLinkRequest(path)/FileShareLinkData(shareLink)）。
 * path 候选：storagePath → path → 原 URL 的 pathname。返回 {url, source, shareStatus}，失败 url 为空。 */
export async function resolveShareLink({ site = SITES.cn, overrides, token, deviceId, artifact, signal, fetchImpl = fetch }) {
  const s = resolveSite(site, overrides)
  const paths = []
  const push = (v) => { v = String(v ?? "").trim(); if (v && !paths.includes(v)) paths.push(v) }
  push(artifact?.storagePath); push(artifact?.path)
  try { if (/^https?:\/\//i.test(artifact?.url ?? "")) push(decodeURIComponent(new URL(artifact.url).pathname.replace(/^\//, ""))) } catch {}
  if (!token || !paths.length) return { url: "", source: "", shareStatus: token ? "无path" : "未登录" }
  let lastStatus = ""
  for (const path of paths) {
    try {
      const response = await fetchImpl(`${s.apiBase}/v1/files/share-links`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}`,
          "x-app-version": APP_VERSION, "x-client-platform": CLIENT_PLATFORM, "x-device-id": deviceId },
        body: JSON.stringify({ path }), signal,
      })
      lastStatus = String(response?.status ?? "?")
      if (!response?.ok) continue
      const payload = await response.json().catch(() => null)
      for (const [key, value] of findDownloadFields(payload)) {
        if (/^https?:\/\//i.test(value)) return { url: value, source: "share-links", shareStatus: lastStatus }
        if ((key === "shareLink" || key === "path" || key === "storagePath") && value) {
          try { return { url: new URL(value.replace(/^\//, ""), `${s.webBase}/`).href, source: "share-links", shareStatus: lastStatus } } catch {}
        }
      }
      lastStatus = `${lastStatus}无链接`
    } catch (error) { lastStatus = `ERR ${String(error?.message ?? error).slice(0, 40)}` }
  }
  return { url: "", source: "", shareStatus: lastStatus }
}

/** 视频/文件链接：优先 share-links 公开链接，失败回退 artifacts 直链，标注来源与状态码。 */
export async function resolveArtifactLink(options) {
  const share = await resolveShareLink(options)
  if (share.url) return share
  const direct = directArtifactUrl(options.artifact, resolveSite(options.site ?? SITES.cn, options.overrides))
  return { url: direct, source: direct ? "artifacts直链" : "", shareStatus: share.shareStatus }
}

function shortUrl(url) {
  try { const u = new URL(url); return `${u.hostname}${u.pathname}`.slice(0, 120) } catch { return String(url).slice(0, 120) }
}

function findDownloadFields(node, depth = 0, out = []) {
  if (!node || typeof node !== "object" || depth > 6) return out
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === "string" && value.trim() &&
        ["downloadUrl", "imageDownloadUrl", "url", "storagePath", "path", "shareLink"].includes(key)) {
      out.push([key, value.trim()])
    } else if (value && typeof value === "object") findDownloadFields(value, depth + 1, out)
  }
  return out
}

/**
 * 带登录态下载产物转 data URL，并记录每个候选端点的状态码便于真机定位。
 * 路线：artifacts 域名+storagePath → 原 URL → /v1/files/{fileId} 元数据二跳 →
 * POST /v1/files/share-links {path} 换分享链接（APK FileShareLinkRequest(path=…)）。
 * 只对 Today 自家域名带 Authorization。
 */
export async function downloadArtifactWithDiagnostics({ site = SITES.cn, overrides, token, deviceId, artifact, signal, fetchImpl = fetch }) {
  const s = resolveSite(site, overrides)
  const attempts = []
  if (!artifact || String(artifact.url ?? "").startsWith("data:")) return { artifact: null, attempts }
  const maxBytes = artifact.isImage ? ARTIFACT_MAX_BYTES.image : ARTIFACT_MAX_BYTES.file
  if (artifact.size > maxBytes) { attempts.push({ url: "(size)", status: `>${maxBytes}` }); return { artifact: null, attempts } }
  const headersFor = (hostname) => {
    const headers = { accept: "*/*", "x-app-version": APP_VERSION, "x-client-platform": CLIENT_PLATFORM, "x-device-id": deviceId }
    if (token && isTodayHost(hostname, s)) headers.authorization = `Bearer ${token}`
    return headers
  }
  const tryUrl = async (url) => {
    let parsed
    try { parsed = new URL(url) } catch { return null }
    if (!isTodayHost(parsed.hostname, s) && url !== artifact.url) return null
    let response
    try {
      response = await fetchImpl(url, { headers: headersFor(parsed.hostname), signal, redirect: "manual" })
      // 手动跟重定向：307 的 Location 可能是签名直链，自动跟随在宿主
      // fetch 里可能被吞；逐跳记录状态与目标主机便于真机定位。
      for (let hop = 0; hop < 5 && response && [301, 302, 303, 307, 308].includes(response.status); hop++) {
        const location = response.headers?.get?.("location") ?? ""
        attempts.push({ url: shortUrl(url), status: `${response.status}→${location ? shortUrl(new URL(location, url).href) : "无Location"}` })
        if (!location) break
        const next = new URL(location, url).href
        const nextHost = new URL(next).hostname
        response = await fetchImpl(next, {
          headers: isTodayHost(nextHost, s) ? headersFor(nextHost) : { accept: "*/*" },
          signal, redirect: "manual",
        })
        url = next
      }
    } catch (error) {
      attempts.push({ url: shortUrl(url), status: `ERR ${String(error?.message ?? error).slice(0, 60)}` })
      return null
    }
    attempts.push({ url: shortUrl(url), status: response?.status ?? "?" })
    if (!response?.ok) return null
    const contentType = String(response.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase()
    const expected = String(artifact.mimeType ?? "").toLowerCase()
    const expectedExt = String(artifact.filename ?? "").split(".").pop()?.toLowerCase()
    const wantsJson = expected.includes("json") || expectedExt === "json"
    const wantsHtml = expected.includes("html") || expectedExt === "html" || expectedExt === "htm"
    if (contentType.includes("application/json") && !wantsJson) {
      // 元数据 JSON：挖 downloadUrl/storagePath 二跳
      try {
        const payload = await response.clone().json()
        for (const [key, value] of findDownloadFields(payload)) {
          const next = /^https?:\/\//i.test(value) ? value
            : key === "storagePath" || key === "path" ? `${s.artifactsBase}/${value.replace(/^\//, "")}` : ""
          if (next && next !== url) { const got = await tryUrl(next); if (got) return got }
        }
      } catch {}
      return null
    }
    if (contentType.includes("text/html") && !wantsHtml) return null
    const declared = Number(response.headers?.get?.("content-length")) || 0
    if (declared > maxBytes) return null
    let buf
    try { buf = Buffer.from(await response.arrayBuffer()) } catch { return null }
    if (!buf.length || buf.length > maxBytes) return null
    let mimeType = (contentType && contentType !== "application/octet-stream" ? contentType : "") || sniffMime(buf) || expected || "application/octet-stream"
    if (artifact.isImage && !mimeType.startsWith("image/")) return null
    let filename = dispositionFilename(response.headers?.get?.("content-disposition")) || artifact.filename
    const ext = MIME_EXT[mimeType]
    if (ext && !new RegExp(`\\.${ext}$`, "i").test(filename) && !/\.[a-z0-9]{1,10}$/i.test(filename)) filename = `${filename}.${ext}`
    return { ...artifact, filename, url: `data:${mimeType};base64,${buf.toString("base64")}`, mimeType, size: buf.length }
  }
  for (const url of artifactDownloadCandidates(artifact, s)) {
    const got = await tryUrl(url)
    if (got) return { artifact: got, attempts }
  }
  // 元数据二跳：GET /v1/files/{fileId}
  const metaId = artifact.fileId || artifact.id
  if (metaId) {
    const got = await tryUrl(`${s.apiBase}/v1/files/${encodeURIComponent(metaId)}`)
    if (got) return { artifact: got, attempts }
  }
  // share-links：POST /v1/files/share-links {path}
  const sharePath = artifact.storagePath || artifact.path
  if (sharePath && token) {
    const url = `${s.apiBase}/v1/files/share-links`
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { ...headersFor(new URL(s.apiBase).hostname), "content-type": "application/json" },
        body: JSON.stringify({ path: sharePath }),
        signal,
      })
      attempts.push({ url: shortUrl(url), status: response?.status ?? "?" })
      if (response?.ok) {
        const payload = await response.json().catch(() => null)
        for (const [, value] of findDownloadFields(payload)) {
          if (/^https?:\/\//i.test(value)) { const got = await tryUrl(value); if (got) return { artifact: got, attempts } }
        }
      }
    } catch (error) {
      attempts.push({ url: shortUrl(url), status: `ERR ${String(error?.message ?? error).slice(0, 60)}` })
    }
  }
  return { artifact: null, attempts }
}

export async function downloadArtifact(options) {
  return (await downloadArtifactWithDiagnostics(options)).artifact
}

export function formatDownloadAttempts(attempts) {
  if (!attempts?.length) return ""
  // 只回状态码序列，不把整串 URL 刷进对话；完整诊断走 log
  return attempts.map((a) => String(a.status)).join(" / ")
}
