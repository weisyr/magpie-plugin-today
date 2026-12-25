// Today · 导出形象资源
//
// 顶部形象（黑猫「黑帅」等 6 个动物形象）的各状态动画不在 APK 里，
// 是登录后由 GET {api}/v1/config 下发的。APK 中 AppConfigResponse 字段为
// defaultAvatars / defaultAvatarGroups / defaultAvatarStatesGroups / characters；
// 真机验证 defaultAvatars 只是 12 张默认剪影头像，顶部动物形象在
// defaultAvatarStatesGroups（StatefulAvatarGroupDto → StatefulAvatarOptionDto(url)
// / AvatarStatesDto(idle/replying…) / AvatarVideoAssetDto），故优先提取后者，
// defaultAvatars 仅作兜底并标注。
// 本模块用插件已登录的 Bearer token 拉 config（token 不出手机、不进聊天），
// 提取全部形象状态资源，逐个带鉴权下载转 data URL 回传 DSH 并列清单；
// 下载失败/超上限保留原链接并明说。国内站 api.todayai.cn、国际站 api.today.ai 同理。

import { downloadArtifactWithDiagnostics, fetchAppConfig, formatDownloadAttempts } from "./http.mjs"
import { createStoreZip } from "./zip.mjs"
import { resolveSite, SITES } from "./sites.mjs"

/** 触发指令：「导出形象资源」只列清单；「导出形象资源 黑帅」只打该形象（防大包刷白 DSH） */
export function parseAvatarExportCommand(text) {
  const raw = String(text ?? "").trim()
  const m = raw.match(/^(?:导出|下载|提取)\s*(?:today\s*)?(?:的)?形象(?:资源|动画|图片|视频)?(?:\s+(.+?))?[。！!？?]*$/i)
  if (m) return { name: (m[1] ?? "").trim() }
  const en = raw.match(/^export[-_ ]?avatars?(?:\s+(.+?))?$/i)
  if (en) return { name: (en[1] ?? "").trim() }
  return null
}
export function isAvatarExportCommand(text) { return parseAvatarExportCommand(text) !== null }
export const AVATAR_ZIP_MAX_BYTES = 4 * 1024 * 1024

const URL_KEYS = ["url", "videoUrl", "imageUrl", "assetUrl", "mediaUrl", "downloadUrl", "fileUrl", "src", "href", "path", "storagePath", "posterUrl", "thumbnailUrl"]
const NAME_KEYS = ["name", "displayName", "title", "label", "avatarName", "id", "avatarId", "key"]
const STATE_KEYS = ["state", "status", "scene", "action", "kind", "type"]
const MIME_BY_EXT = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  svg: "image/svg+xml", avif: "image/avif", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", wav: "audio/wav", json: "application/json", zip: "application/zip",
}

function firstString(obj, keys) {
  for (const k of keys) {
    const v = obj?.[k]
    if (typeof v === "string" && v.trim()) return v.trim()
    if (v && typeof v === "object" && typeof v.url === "string" && v.url.trim()) return v.url.trim()
  }
  return ""
}

function extOf(name) {
  const m = String(name ?? "").split(/[?#]/)[0].match(/\.([a-z0-9]{1,10})$/i)
  return m ? m[1].toLowerCase() : ""
}

function safeName(s, fallback) {
  const clean = String(s ?? "").replace(/[\\/:*?"<>|[\]\r\n]+/g, "-").trim()
  return clean || fallback
}

/** 顶部动物形象字段（优先）与默认剪影头像字段（兜底） */
const PRIMARY_KEYS = ["defaultAvatarStatesGroups", "defaultAvatarGroups", "avatarStatesGroupOptions", "avatarGroupOptions", "characters", "characterOptions"]
const FALLBACK_KEYS = ["defaultAvatars"]

/** 在任意层级找指定字段（可能包在 data/result/config 里） */
function findField(node, keys, depth = 0, seen = new WeakSet()) {
  if (!node || typeof node !== "object" || depth > 6 || seen.has(node)) return null
  seen.add(node)
  for (const k of keys) {
    const v = node[k]
    if (Array.isArray(v) && v.length) return { key: k, value: v }
    if (v && typeof v === "object" && Object.keys(v).length) return { key: k, value: v }
  }
  for (const v of Object.values(node)) {
    const hit = findField(v, keys, depth + 1, seen)
    if (hit) return hit
  }
  return null
}


const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function humanName(v) {
  const t = String(v ?? "").trim()
  if (!t || t.length > 30 || UUID_RE.test(t) || /^[0-9a-f]{24,}$/i.test(t)) return ""
  return t
}
const OPTION_KEYS = ["options", "avatarOptions", "stateOptions", "avatars", "characters", "items", "list"]
function hasOwnResources(node) {
  if (!node || typeof node !== "object") return false
  if (node.states || node.avatarStates || node.assets || node.videos) return true
  return URL_KEYS.some((k) => typeof node[k] === "string" && node[k].trim())
}
/** 组 → 形象单元：defaultAvatarStatesGroups 可能是 1 组含 6 个 options，也可能是 6 组各 1 形象 */
function expandUnits(node, groupName = "", depth = 0) {
  if (!node || typeof node !== "object" || depth > 6) return []
  if (Array.isArray(node)) return node.flatMap((n) => expandUnits(n, groupName, depth + 1))
  const ownName = humanName(firstString(node, ["name", "displayName", "title", "label", "avatarName"]))
  for (const k of OPTION_KEYS) {
    const v = node[k]
    if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object")) {
      const units = v.flatMap((n) => expandUnits(n, ownName || groupName, depth + 1))
      if (units.length) return units
    }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const units = Object.values(v).flatMap((n) => expandUnits(n, ownName || groupName, depth + 1))
      if (units.length) return units
    }
  }
  if (hasOwnResources(node)) return [{ node, name: ownName, groupName }]
  // 兜底：往子对象里找形象单元
  const units = Object.values(node).flatMap((v) => (v && typeof v === "object" ? expandUnits(v, ownName || groupName, depth + 1) : []))
  return units.length ? units : [{ node, name: ownName, groupName }]
}

/**
 * config → 全部形象状态资源清单 [{avatar, state, url, filename, mimeType, isImage, type}]
 * 兼容：defaultAvatars 为数组或 {id: avatar} 映射；states 为 {idle:{url}} 映射或数组；
 * 资源为字符串 URL 或 {url/videoUrl/posterUrl,...} 对象。相对路径按 apiBase 补全。
 */
function extractArtifacts(root, source, baseUrl) {
  const units = expandUnits(root)
  const avatars = units.map((u, i) => ({ avatar: u.node, key: String(i), display: u.name || (units.length === 1 ? humanName(u.groupName) : "") || `形象${i + 1}`, index: i + 1 }))
  const out = []
  const seen = new Set()

  let currentIndex = 0
  const add = (avatarName, state, rawUrl, node) => {
    let url = String(rawUrl ?? "").trim()
    if (!url) return
    if (!/^(https?:\/\/|data:)/i.test(url)) {
      try { url = new URL(url, baseUrl || undefined).href } catch { return }
    }
    if (seen.has(url)) return
    seen.add(url)
    const ext = extOf(url) || extOf(node?.filename) || ""
    const mimeType = firstString(node, ["mimeType", "contentType", "mime"]).toLowerCase() || MIME_BY_EXT[ext] || ""
    const isImage = mimeType.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "svg", "avif"].includes(ext)
    const isVideo = mimeType.startsWith("video/") || ["mp4", "webm", "mov"].includes(ext)
    const base = safeName(state, "默认")
    out.push({
      avatar: avatarName || "形象",
      avatarIndex: currentIndex,
      state: state || "默认",
      url,
      filename: `${base}${ext ? `.${ext}` : ""}`,
      mimeType,
      type: isImage ? "image" : isVideo ? "video" : "file",
      isImage,
      source,
      size: Number(node?.size) || 0,
      id: firstString(node, ["id", "fileId"]),
      path: firstString(node, ["path", "storagePath"]),
      storagePath: firstString(node, ["storagePath"]),
    })
  }

  const visit = (node, avatarName, state, depth = 0, seenObj = new WeakSet()) => {
    if (depth > 8) return
    if (typeof node === "string") {
      if (/^(https?:\/\/|\/)/.test(node) && extOf(node)) add(avatarName, state, node, null)
      return
    }
    if (!node || typeof node !== "object" || seenObj.has(node)) return
    seenObj.add(node)
    if (Array.isArray(node)) {
      node.forEach((item, i) => visit(item, avatarName, state, depth + 1, seenObj))
      return
    }
    const nextAvatar = avatarName || humanName(firstString(node, ["name", "displayName", "title", "label", "avatarName"]))
    const ownState = firstString(node, STATE_KEYS)
    const nextState = ownState && ownState !== nextAvatar ? ownState : state
    for (const k of URL_KEYS) {
      const v = node[k]
      if (typeof v === "string" && v.trim()) {
        const suffix = k === "posterUrl" || k === "thumbnailUrl" ? `${nextState || "默认"}-封面` : nextState
        add(nextAvatar, suffix, v, node)
      } else if (v && typeof v === "object") {
        visit(v, nextAvatar, nextState, depth + 1, seenObj)
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (URL_KEYS.includes(k) || NAME_KEYS.includes(k)) continue
      if (!v || typeof v !== "object") {
        // states: { idle: "https://…/idle.mp4" } 这类字符串映射
        if (typeof v === "string") visit(v, nextAvatar, k, depth + 1, seenObj)
        continue
      }
      // 键名像状态名（idle/thinking/…）时带下去，否则保留已有状态
      const childState = /^[a-z][a-z0-9_-]{1,30}$/i.test(k) && !["states", "avatarStates", "assets", "videos", "options", "items", "list"].includes(k)
        ? k : nextState
      visit(v, nextAvatar, childState, depth + 1, seenObj)
    }
  }

  for (const { avatar, display, index } of avatars) {
    currentIndex = index
    visit(avatar, display, "", 0)
  }
  return out
}

/** 优先顶部形象字段逐个试提取（某字段无 URL 资源则落到下一个），最后 defaultAvatars 兜底 */
export function avatarArtifactsOfConfig(config, baseUrl = "") {
  for (const key of PRIMARY_KEYS) {
    const found = findField(config, [key])
    if (!found) continue
    const artifacts = extractArtifacts(found.value, `顶部形象（${key}）`, baseUrl)
    if (artifacts.length) return artifacts
  }
  const fallback = findField(config, FALLBACK_KEYS)
  if (fallback) return extractArtifacts(fallback.value, "默认头像（兜底，非顶部动物形象）", baseUrl)
  return []
}

/**
 * 拉 config → 带鉴权下载全部形象资源 → 打包 today-avatars.zip 直接回传。
 * 真机教训：给 DSH 的 https 直链/share-links 均 404，插件内带鉴权下载是通的，
 * 故不再给链接：zip 以 markdown data URL 链接 + OpenAI file content 双给，
 * 视频逐个 ![状态](data:video/…) 内嵌，图片内嵌。返回 {text, files}。
 */
export async function exportAvatarResources({ site = SITES.cn, overrides, token, deviceId, signal, log = () => {}, fetchImpl, name = "" } = {}) {
  const s = resolveSite(site, overrides)
  const config = await fetchAppConfig({ site: s, overrides, token, deviceId, signal })
  const all = avatarArtifactsOfConfig(config, `${s.apiBase}/`)
  const byAvatar = new Map()
  for (const a of all) {
    const cur = byAvatar.get(a.avatarIndex) ?? { index: a.avatarIndex, name: a.avatar, count: 0 }
    cur.count++; byAvatar.set(a.avatarIndex, cur)
  }
  const groups = [...byAvatar.values()].sort((x, y) => x.index - y.index)
  const listing = groups.map((g) => `${g.index}. ${g.name}（${g.count} 个）`).join("\n")
  if (!name) {
    return { text: all.length ? `共 ${groups.length} 个形象、${all.length} 个资源。发「导出形象资源 序号」导出单个：\n${listing}` : "没找到形象资源。", files: [] }
  }
  const wanted = /^\d+$/.test(name) ? Number(name) : null
  const artifacts = wanted !== null
    ? all.filter((a) => a.avatarIndex === wanted)
    : all.filter((a) => a.avatar === name || a.avatar.includes(name))
  if (all.length && artifacts.length === 0) {
    return { text: `没找到形象「${name}」。可选序号：\n${listing}`, files: [] }
  }
  if (artifacts.length === 0) {
    const keys = config && typeof config === "object" ? Object.keys(config.data ?? config).join(", ") : ""
    return { text: `已拉取 Today 配置，但没找到形象资源字段（defaultAvatarStatesGroups/defaultAvatarGroups/characters/defaultAvatars 均为空）。配置顶层字段：${keys}。请把这条反馈回来再补字段。`, files: [] }
  }
  const displayName = artifacts[0]?.avatar || name
  // 全部带鉴权下载（图片+视频+文件），小批量并发
  const results = new Array(artifacts.length)
  let cursor = 0
  async function worker() {
    while (cursor < artifacts.length) {
      const i = cursor++
      const artifact = artifacts[i]
      try {
        const r = await downloadArtifactWithDiagnostics({ site: s, overrides, token, deviceId, artifact, signal, fetchImpl })
        results[i] = r.artifact; artifact._attempts = r.attempts
      } catch (error) {
        log(`形象资源下载失败 ${artifact.filename}：${error?.message ?? error}`, "warning")
        results[i] = null
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, artifacts.length) }, worker))

  // 打包 zip：形象名/状态文件名，同名加序号
  const entries = []
  const usedNames = new Set()
  artifacts.forEach((artifact, i) => {
    const got = results[i]
    if (!got?.url?.startsWith("data:")) return
    const data = Buffer.from(got.url.split(",", 2)[1] ?? "", "base64")
    if (!data.length) return
    let name = `${safeName(artifact.avatar, "形象")}/${artifact.filename}`
    if (usedNames.has(name)) {
      const dot = name.lastIndexOf(".")
      let n = 2
      while (usedNames.has(dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`)) n++
      name = dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`
    }
    usedNames.add(name)
    entries.push({ name, data })
  })
  // 只回清单 + zip 附件，不逐个内嵌（v0.4.12 数据量刷白 DSH）
  // zip 超 4MB 按条目拆分多包；单文件超限切 .part 分片，单包不超 4MB
  const chunked = []
  for (const e of entries) {
    if (e.data.length <= AVATAR_ZIP_MAX_BYTES) { chunked.push(e); continue }
    const parts = Math.ceil(e.data.length / AVATAR_ZIP_MAX_BYTES)
    for (let i = 0; i < parts; i++) chunked.push({ name: `${e.name}.part${i + 1}of${parts}`, data: e.data.subarray(i * AVATAR_ZIP_MAX_BYTES, (i + 1) * AVATAR_ZIP_MAX_BYTES) })
  }
  const packs = []
  let pack = [], packSize = 0
  for (const e of chunked) {
    if (pack.length && packSize + e.data.length > AVATAR_ZIP_MAX_BYTES) { packs.push(pack); pack = []; packSize = 0 }
    pack.push(e); packSize += e.data.length
  }
  if (pack.length) packs.push(pack)
  const files = packs.map((entriesInPack, i) => {
    const zip = createStoreZip(entriesInPack)
    const filename = packs.length > 1 ? `today-avatars-${safeName(displayName, "形象")}-${i + 1}.zip` : `today-avatars-${safeName(displayName, "形象")}.zip`
    return { filename, fileData: `data:application/zip;base64,${zip.toString("base64")}`, count: entriesInPack.length, bytes: zip.length }
  })
  const lines = [`形象「${displayName}」共 ${artifacts.length} 个资源，下载成功 ${entries.length} 个，已打包（只回 zip，不逐个内嵌）：`]
  artifacts.forEach((artifact, i) => {
    lines.push(results[i] ? `- ${artifact.state}：${artifact.filename}` : `- ${artifact.state}：${artifact.filename} 下载失败。下载尝试：${formatDownloadAttempts(artifact._attempts) || "无"}`)
  })
  for (const f of files) lines.push(`\n[📎 ${f.filename}](<${f.fileData}>)（${f.count} 个文件，${(f.bytes / 1024).toFixed(0)} KB）`)
  if (!files.length) lines.push("\n（全部下载失败，没能打包）")
  return { text: lines.join("\n"), files: files.map(({ filename, fileData }) => ({ filename, fileData })) }
}
