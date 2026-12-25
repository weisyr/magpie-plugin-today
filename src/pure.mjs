// Today AI · 纯函数（无网络、无宿主依赖）

import { createHash, randomUUID } from "node:crypto"
import { NPM } from "./identity.mjs"
import { SITES } from "./sites.mjs"

const ANSWER_PART_TYPES = new Set(["turn", "text", "markdown"])

/** content.text 可能是字符串、字符串数组（流式分段）或缺失 */
export function textOf(value) {
  if (typeof value === "string") return value
  if (!Array.isArray(value)) return ""
  let out = ""
  for (const s of value) if (typeof s === "string") out += s
  return out
}

/**
 * canonical 消息正文 → { answer, thinking }。
 * body.parts[] 每项 { messageType, content }：
 *   content.presentation === "thinking" → 思考过程，不算回答
 *   messageType ∈ {turn, text, markdown} → 回答正文
 */
export function textOfMessage(message) {
  let answer = ""
  let thinking = ""
  for (const part of message?.body?.parts ?? []) {
    const content = part?.content
    if (!content || typeof content !== "object") continue
    const chunk = textOf(content.text)
    if (!chunk) continue
    if (content.presentation === "thinking") {
      thinking += chunk
      continue
    }
    if (ANSWER_PART_TYPES.has(part?.messageType)) answer += chunk
  }
  return { answer, thinking }
}

const ARTIFACT_CONTAINER_KEYS = new Set([
  "uploadedFile", "uploadedFiles", "file", "files", "attachment", "attachments",
  "artifact", "artifacts", "asset", "assets", "media", "output", "outputs", "result", "results",
])
const ARTIFACT_TYPES = new Set([
  "image", "file", "attachment", "artifact", "asset", "media", "document", "spreadsheet",
  "presentation", "video", "audio", "archive", "pdf",
])
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp", "ico"])
const MIME_BY_EXTENSION = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp", pdf: "application/pdf",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv", ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg",
  wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", zip: "application/zip",
  rar: "application/vnd.rar", "7z": "application/x-7z-compressed", tar: "application/x-tar",
  gz: "application/gzip", txt: "text/plain", md: "text/markdown", json: "application/json",
}

function firstString(...values) {
  for (const value of values) if (typeof value === "string" && value.trim()) return value.trim()
  return ""
}

function extensionFromName(name) {
  const clean = String(name ?? "").split(/[?#]/)[0]
  const match = clean.match(/\.([a-z0-9]{1,10})$/i)
  return match ? match[1].toLowerCase() : ""
}

function artifactFromNode(node, context = {}, baseUrl = "") {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null
  const nested = node.uploadedFile && typeof node.uploadedFile === "object" ? node.uploadedFile : null
  const source = nested ?? node
  const filename = firstString(source.filename, source.fileName, source.name, node.filename, node.fileName, node.name, source.title, node.title)
  const mimeType = firstString(source.mimeType, source.contentType, source.mime, node.mimeType, node.contentType).toLowerCase()
  const type = firstString(source.type, source.kind, node.type, node.kind, context.type).toLowerCase()
  let url = firstString(
    source.downloadUrl, source.url, source.fileUrl, source.assetUrl, source.mediaUrl,
    source.imageUrl?.url, source.imageUrl, source.src, source.href,
    node.downloadUrl, node.url, node.fileUrl, node.assetUrl, node.mediaUrl,
    node.imageUrl?.url, node.imageUrl, node.src, node.href,
    source.previewUrl, node.previewUrl,
    source.path, source.storagePath, node.path, node.storagePath,
  )
  const dataUrl = firstString(source.dataUrl, source.data_url, node.dataUrl, node.data_url)
  const base64 = firstString(source.b64_json, source.base64, source.data, node.b64_json, node.base64)
  const extension = extensionFromName(filename) || extensionFromName(url)
  const inferredMime = mimeType || MIME_BY_EXTENSION[extension] || ""
  if (!url && dataUrl.startsWith("data:")) url = dataUrl
  if (!url && base64 && /^[a-z0-9+/=_-]+$/i.test(base64.replace(/\s/g, "")) && inferredMime) {
    url = `data:${inferredMime};base64,${base64.replace(/\s/g, "")}`
  }
  if (url && !/^(https?:\/\/|data:)/i.test(url)) {
    // Today 产物地址可能是相对路径或协议相对地址；按站点 API 基址补全，
    // 否则会被静默丢弃。补不全（无基址/非法）才放弃。
    try { url = new URL(url, baseUrl || undefined).href } catch { url = "" }
  }
  if (!url || !/^(https?:\/\/|data:)/i.test(url)) return null
  const hasFileSignal = Boolean(
    nested || context.container || mimeType || filename || source.fileRef || node.fileRef ||
    source.downloadUrl || node.downloadUrl || ARTIFACT_TYPES.has(type) ||
    source.imageUrl || node.imageUrl || dataUrl || base64,
  )
  if (!hasFileSignal) return null
  const isImage = inferredMime.startsWith("image/") || type === "image" || IMAGE_EXTENSIONS.has(extension) || url.startsWith("data:image/")
  const ext = extension || Object.entries(MIME_BY_EXTENSION).find(([, m]) => m === inferredMime)?.[0] || ""
  const fallbackName = isImage ? `生成的图片${ext ? `.${ext}` : ""}` : ext ? `下载文件.${ext}` : "下载文件"
  // ver_…/nd_… 是 Today 内部版本/节点 id，不是文件名（真机 DSH 显示 ver_… 无法显示）
  const opaqueName = /^(ver|nd|file)_[a-z0-9]+(\.[a-z0-9]+)?$/i.test(filename)
  const fileRef = source.fileRef ?? node.fileRef ?? {}
  return {
    url,
    id: firstString(source.id, node.id),
    fileId: firstString(fileRef.fileId, source.fileId, node.fileId),
    versionId: firstString(fileRef.versionId, source.versionId, node.versionId),
    path: firstString(source.path, node.path),
    storagePath: firstString(source.storagePath, node.storagePath),
    size: Number(source.size ?? node.size) || 0,
    filename: !filename || opaqueName ? fallbackName : filename,
    mimeType: inferredMime,
    type: isImage ? "image" : type || "file",
    isImage,
  }
}

/**
 * canonical 助手消息 → 全部文件产物（图片/文档/表格/视频/音频/压缩包等）。
 * Today 的产物可能挂在 body.parts 的 uploadedFile/file/attachment/artifact 等字段，
 * 也可能直接是 image/file part；旧实现只读 text，产物因此被丢弃。
 */
export function artifactsOfMessage(message, baseUrl = "") {
  const out = []
  const seenUrls = new Set()
  const seenObjects = new WeakSet()
  const add = (artifact) => {
    if (!artifact || seenUrls.has(artifact.url)) return
    seenUrls.add(artifact.url)
    out.push(artifact)
  }
  const visit = (node, context = {}, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 8 || seenObjects.has(node)) return
    seenObjects.add(node)
    if (Array.isArray(node)) {
      for (const item of node) visit(item, context, depth + 1)
      return
    }
    if (node.presentation === "thinking" || node.content?.presentation === "thinking") return
    add(artifactFromNode(node, context, baseUrl))
    for (const [key, value] of Object.entries(node)) {
      if (!value || typeof value !== "object") continue
      if (key === "thumbnail" || key === "thumbnailUrl" || key === "preview" || key === "previewUrl") continue
      visit(value, {
        container: context.container || ARTIFACT_CONTAINER_KEYS.has(key),
        type: firstString(node.messageType, node.type, node.kind, context.type),
      }, depth + 1)
    }
  }
  visit(message?.body?.parts ?? [], {}, 0)
  for (const key of ["attachments", "artifacts", "files", "assets", "media", "outputs"]) {
    visit(message?.[key] ?? [], { container: true }, 0)
  }
  return out
}

function markdownLabel(name) {
  return String(name ?? "下载文件").replace(/[\r\n[\]]+/g, " ").trim() || "下载文件"
}

function markdownDestination(url) {
  return `<${String(url).replace(/>/g, "%3E")}>`
}

/** 文件产物 → DSH 可渲染 markdown：图片内嵌，其余文件下载链接。 */
export function artifactMarkdown(artifact) {
  if (!artifact?.url) return ""
  let label = markdownLabel(artifact.filename)
  // uuid/超长文件名不可读，缩成类型名+扩展名（如 视频.mp4）
  if (label.length > 40 || /^[0-9a-f]{8}-[0-9a-f-]{27,}/i.test(label)) {
    const ext = extensionFromName(label)
    const kind = artifact.isImage ? "图片" : artifact.type === "video" || artifact.mimeType?.startsWith("video/") ? "视频"
      : artifact.type === "audio" || artifact.mimeType?.startsWith("audio/") ? "音频" : "文件"
    label = ext ? `${kind}.${ext}` : kind
  }
  const destination = markdownDestination(artifact.url)
  // 图片与已下载内嵌的视频用 ![] 内嵌（DSH 可直接显示/播放）；其余文件下载链接
  const embed = artifact.isImage || String(artifact.url).startsWith("data:video/")
  return embed ? `![${label}](${destination})` : `[📎 ${label}](${destination})`
}

export function artifactsMarkdown(artifacts) {
  return (Array.isArray(artifacts) ? artifacts : []).map(artifactMarkdown).filter(Boolean).join("\n\n")
}

/** 整条快照差分 → 增量尾巴 */
export function deltaOf(previous, next) {
  const p = typeof previous === "string" ? previous : ""
  const n = typeof next === "string" ? next : ""
  if (n.length >= p.length && n.startsWith(p)) return { text: n.slice(p.length), total: n }
  if (n.length > p.length) return { text: n.slice(p.length), total: n }
  return { text: "", total: p }
}

/** 判断助手消息是否对应本轮 clientMessageId */
export function isReplyTo(message, clientMessageId) {
  if (!message || !clientMessageId) return false
  if (message.role !== "assistant") return false
  if (message.originClientMessageId === clientMessageId) return true
  const many = message.originClientMessageIds
  return Array.isArray(many) && many.includes(clientMessageId)
}

/** 判断助手消息是否已结束 */
export function isMessageDone(message) {
  if (!message) return false
  if (message.isFinal === true) return true
  return message.state === "completed" || message.state === "interrupted"
}

function contentToText(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  let out = ""
  for (const piece of content) {
    if (typeof piece === "string") {
      out += piece
      continue
    }
    if (piece?.type === "text" && typeof piece.text === "string") out += piece.text
  }
  return out
}

/** 从 OpenAI messages 中提取 system / developer 指令 */
export function systemPromptFromMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const parts = []
  for (const m of list) {
    if (m?.role !== "system" && m?.role !== "developer") continue
    const t = contentToText(m.content).trim()
    if (t) parts.push(t)
  }
  return parts.join("\n\n").trim()
}

// DSH 会把 system-reminder / 技能目录等注入拼进 user 消息（真机截图证实），
// 纯对话只许带用户原话，这些注入块必须整块剥掉。
const INJECTED_TAGS = [
  "system-reminder", "system_reminder", "available_skills", "available-skills",
  "available_tools", "available-tools", "skill-catalog", "skills-catalog",
  "tool-catalog", "tools-catalog", "system", "system-prompt", "system_prompt",
  "developer", "developer-message", "reminder", "tool-reminder",
  "context", "injected-context", "instructions", "system-instructions",
]

/** 剥掉 DSH 注入块（成对标签整块删，未闭合的删到文末），只留用户原话 */
export function stripInjectedText(text) {
  let s = typeof text === "string" ? text : ""
  for (const tag of INJECTED_TAGS) {
    const paired = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}\\s*>`, "gi")
    s = s.replace(paired, "")
    // 未闭合注入块：从开标签删到文末（注入通常拼在原话之后/之前整段）
    const unclosed = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*$`, "i")
    if (new RegExp(`<${tag}(?:\\s[^>]*)?>`, "i").test(s)) s = s.replace(unclosed, "")
    // 孤立闭标签
    s = s.replace(new RegExp(`</${tag}\\s*>`, "gi"), "")
  }
  return s.replace(/\n{3,}/g, "\n\n").trim()
}

/** 最后一条真正含用户原话（或附件）的 user 消息 content；纯注入消息跳过往前找 */
export function lastUserContent(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]
    if (m?.role !== "user") continue
    if (stripInjectedText(contentToText(m.content))) return m.content
    if (attachmentsOf(m.content).length > 0) return m.content
  }
  return undefined
}

/** OpenAI messages → 单条 Today 文本（优先最后一条 user，首轮可附带 system 指令，无 user 时拍平） */
export function promptFromMessages(messages, { maxBytes = 1_000_000, includeSystem = false, pureChat = false } = {}) {
  const list = Array.isArray(messages) ? messages : []
  let picked = ""
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]
    if (m?.role !== "user") continue
    const t = stripInjectedText(contentToText(m.content))
    if (t) {
      picked = t
      break
    }
  }
  if (pureChat) return truncate(picked, maxBytes)
  if (!picked) {
    const flat = []
    for (const m of list) {
      const t = stripInjectedText(contentToText(m?.content))
      if (t) flat.push(`${m?.role ?? "user"}: ${t}`)
    }
    picked = flat.join("\n\n").trim()
  } else if (includeSystem) {
    const sys = systemPromptFromMessages(list)
    if (sys) picked = `${sys}\n\n${picked}`
  }
  return truncate(picked, maxBytes)
}

/** 从 OpenAI content 中提取待上传图片（仅接受 data:image/*;base64 URL，不拉取任何远程/本地 HTTP 地址以杜绝 SSRF） */
export function attachmentsOf(content, { max = 4 } = {}) {
  const out = []
  if (!Array.isArray(content)) return out
  for (const piece of content) {
    if (out.length >= max) break
    if (piece?.type !== "image_url") continue
    const url = typeof piece.image_url === "string" ? piece.image_url : piece.image_url?.url
    if (typeof url !== "string" || !url) continue
    if (url.startsWith("data:")) {
      const comma = url.indexOf(",")
      if (comma < 0) continue
      const header = url.slice(5, comma)
      if (!header.includes("base64")) continue
      const mimeType = header.split(";")[0].trim().toLowerCase()
      if (!mimeType.startsWith("image/")) continue
      out.push({ kind: "data", mimeType, base64: url.slice(comma + 1) })
    }
  }
  return out
}

export function extensionOf(mimeType) {
  const m = String(mimeType ?? "").toLowerCase()
  if (m.includes("png")) return "png"
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg"
  if (m.includes("webp")) return "webp"
  if (m.includes("gif")) return "gif"
  return "png"
}

/** 按 JSON.stringify 转义后的 UTF-8 字节数计算长度 */
export function escapedBytes(text) {
  const s = typeof text === "string" ? text : ""
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x20) {
      n += c === 0x0a || c === 0x09 ? 2 : 6
      continue
    }
    if (c === 0x22 || c === 0x5c) {
      n += 2
      continue
    }
    if (c < 0x80) {
      n += 1
      continue
    }
    if (c < 0x800) {
      n += 2
      continue
    }
    if (c >= 0xd800 && c < 0xdc00) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next < 0xe000) {
        n += 4
        i++
        continue
      }
      n += 6
      continue
    }
    if (c >= 0xdc00 && c < 0xe000) {
      n += 6
      continue
    }
    n += 3
  }
  return n
}

function cutForward(s, begin, budget) {
  let bytes = 0
  let i = begin
  while (i < s.length) {
    const c = s.charCodeAt(i)
    let w
    let step = 1
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1)
      if (next >= 0xdc00 && next < 0xe000) {
        w = 4
        step = 2
      } else {
        w = 6
      }
    } else if (c < 0x20) w = c === 0x0a || c === 0x09 ? 2 : 6
    else if (c === 0x22 || c === 0x5c) w = 2
    else if (c < 0x80) w = 1
    else if (c < 0x800) w = 2
    else if (c < 0xdc00 || c >= 0xe000) w = 3
    else w = 6
    if (bytes + w > budget) break
    bytes += w
    i += step
  }
  return i
}

function cutBackward(s, end, budget) {
  let bytes = 0
  let i = end
  while (i > 0) {
    let start = i - 1
    const c = s.charCodeAt(start)
    if (c >= 0xdc00 && c < 0xe000 && start > 0) {
      const prev = s.charCodeAt(start - 1)
      if (prev >= 0xd800 && prev < 0xdc00) start--
    }
    const u = s.codePointAt(start)
    let w
    if (u < 0x20) w = u === 0x0a || u === 0x09 ? 2 : 6
    else if (u === 0x22 || u === 0x5c) w = 2
    else if (u < 0x80) w = 1
    else if (u < 0x800) w = 2
    else if (u < 0x10000) w = u >= 0xd800 ? 6 : 3
    else w = 4
    if (bytes + w > budget) break
    bytes += w
    i = start
  }
  return i
}

/** 按转义字节留头 60% + 尾 40% 截断，落在完整码点上 */
export function truncate(text, maxBytes) {
  const s = typeof text === "string" ? text : ""
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 1_000_000
  if (escapedBytes(s) <= limit) return s
  const reserve = Math.min(200, Math.floor(limit * 0.2))
  const headBudget = Math.floor((limit - reserve) * 0.6)
  const tailBudget = limit - reserve - headBudget
  const headEnd = cutForward(s, 0, headBudget)
  const tailStart = cutBackward(s, s.length, tailBudget)
  const omitted = s.length - (headEnd + (s.length - tailStart))
  if (omitted <= 0) return s
  return `${s.slice(0, headEnd)}\n\n…（上下文过长，中间 ${omitted} 字符已省略）…\n\n${s.slice(tailStart)}`
}

export function bodyForPrompt(prompt) {
  return {
    parts: [{ id: randomUUID(), type: "text", text: String(prompt ?? "") }],
  }
}

export function byteLength(value) {
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8")
}

/** Set-Cookie 数组 → Cookie 请求头 */
export function cookieFromSetCookies(list) {
  const jar = new Map()
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== "string") continue
    const first = raw.split(";")[0]
    const eq = first.indexOf("=")
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    if (!name || /^max-age$/i.test(name)) continue
    if (value === "" || value === "deleted") {
      jar.delete(name)
      continue
    }
    jar.set(name, value)
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ")
}

/** 规范化粘贴的 Cookie 字符串（支持 Cookie: 前缀、多行、__Secure-better-auth.session_token） */
export function normalizeCookieInput(raw) {
  let s = String(raw ?? "").trim()
  if (!s) return ""
  s = s.replace(/^\s*cookie\s*:\s*/i, "")
  s = s.replace(/[\r\n]+/g, "; ")
  const parts = s
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.includes("="))
  return parts.join("; ")
}

export function jwtExpiryMs(token) {
  const s = String(token ?? "")
  const bits = s.split(".")
  if (bits.length < 2) return null
  try {
    const json = Buffer.from(bits[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    const exp = JSON.parse(json)?.exp
    return typeof exp === "number" ? exp * 1000 : null
  } catch {
    return null
  }
}

export function deviceIdFor(seed) {
  const h = createHash("sha256").update(String(seed ?? "")).digest("hex")
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
  return `web_${uuid}`
}

export function chunkFrame({ id, model, created, delta, finishReason = null, usage }) {
  const frame = {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: delta ?? {}, finish_reason: finishReason }],
  }
  if (usage) frame.usage = usage
  return `data: ${JSON.stringify(frame)}\n\n`
}

export const SSE_DONE = "data: [DONE]\n\n"

export function completionFrame({ id, model, created, text, reasoning = "", toolCalls = null, finishReason, usage, files = null }) {
  const hasTools = Array.isArray(toolCalls) && toolCalls.length > 0
  // files: OpenAI file content parts [{filename, fileData(data URL)}]，与正文 markdown 链接双给
  const content = Array.isArray(files) && files.length
    ? [{ type: "text", text }, ...files.map((f) => ({ type: "file", file: { filename: f.filename, file_data: f.fileData } }))]
    : hasTools && !text ? null : text
  const message = { role: "assistant", content }
  if (reasoning) message.reasoning_content = reasoning
  if (hasTools) message.tool_calls = toolCalls
  return {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [{ index: 0, message, finish_reason: finishReason || (hasTools ? "tool_calls" : "stop") }],
    usage,
  }
}

export function estimateTokens(text) {
  const s = typeof text === "string" ? text : ""
  let cjk = 0
  for (const ch of s) if (ch.codePointAt(0) > 0x2e80) cjk++
  const rest = s.length - cjk
  return Math.ceil(cjk / 1.6 + rest / 4)
}

/** 构建单个模型定义（静态兜底与动态目录共用） */
export function buildModelRow({
  id,
  name,
  apiUrl,
  npm = NPM,
  contextWindow = 200_000,
  attachments = true,
  reasoning = true,
  tools = true,
}) {
  return {
    id,
    name,
    api: { id, url: apiUrl, npm },
    status: "active",
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: contextWindow, output: 64_000 },
    modalities: { input: attachments ? ["text", "image"] : ["text"], output: ["text"] },
    capabilities: {
      temperature: false,
      reasoning: Boolean(reasoning),
      toolcall: Boolean(tools),
      attachment: Boolean(attachments),
      input: { text: true, image: Boolean(attachments), audio: false, video: false, pdf: false },
      output: { text: true },
    },
  }
}

/** 未登录 / 拉目录失败时的站点兜底静态模型表 */
export function staticModels(
  site = SITES.cn,
  { npm = NPM, contextWindow = 200_000, attachments = true, reasoning = true, tools = true } = {},
) {
  const s = site ?? SITES.cn
  const id = s.fallbackModelId || "today"
  const name = s.fallbackModelName || `${s.name}（账号当前档位）`
  return {
    [id]: buildModelRow({
      id,
      name,
      apiUrl: s.apiBase,
      npm,
      contextWindow,
      attachments,
      reasoning,
      tools,
    }),
  }
}
