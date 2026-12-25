// Today · Muse 1.0 交付层移植（v0.5.0）
// 纯原话已是本插件默认；这里补 Muse 插件真机验证过的交付逻辑：
// 标题请求本地拦截、对话指纹绑定、重试去重、文件经 DSH write+present
// 工具交付（不再把大 data URL 塞正文刷白对话框）、天气卡。

import { createHash, randomUUID } from "node:crypto"

const hashOf = (parts) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32)

export function normalizeReply(text) {
  return String(text || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[[^\]]*\]\(data:[^)]*\)/g, "")
    .replace(/```dsh-ui[\s\S]*?```/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
}

const AUX_RE = /^(Write a Timeline report for |Repair the draft to meet the format|You are performing a CONTEXT CHECKPOINT|This is an automatically generated c)/
export const isAuxWords = (w) => AUX_RE.test(String(w ?? "").trim())

// Conversation fingerprint keys, same scheme as the Muse plugin:
// full (prev user words + last reply), words-only, last pair. Any hit
// reuses the upstream conversation; first turn has no lookup keys.
export function conversationKeys(prevUserWords, lastAssistant, prompt) {
  const prev = (prevUserWords ?? []).filter(Boolean).filter((w) => !isAuxWords(w))
  const lookupKeys = prev.length
    ? [
        hashOf([...prev, normalizeReply(lastAssistant)]),
        hashOf(prev),
        hashOf([prev[prev.length - 1], normalizeReply(lastAssistant)]),
      ]
    : []
  const registerKeys = (replyText) => [
    hashOf([...prev, prompt, normalizeReply(replyText)]),
    hashOf([...prev, prompt]),
    hashOf([prompt, normalizeReply(replyText)]),
  ]
  const requestKey = hashOf([...prev, normalizeReply(lastAssistant), prompt])
  return { lookupKeys, registerKeys, requestKey }
}

// DSH session-title auxiliary request: answer locally from the first
// human message, never send upstream (no quota, no stray conversation).
export function titleIntercept(prompt) {
  if (isAuxWords(prompt)) return "（后台辅助任务，插件已本地拦截，未发送上游。）"
  const m = /^Generate the session title from this JSON array of human messages:\s*(\[[\s\S]*\])\s*$/.exec(
    String(prompt ?? "").trim(),
  )
  if (!m) return null
  try {
    const arr = JSON.parse(m[1])
    const first = Array.isArray(arr) ? String(arr[0]?.text ?? "").trim() : ""
    return first ? first.slice(0, 40) : "新对话"
  } catch {
    return null
  }
}

// Extract data-URL markdown files from reply text. Returns cleaned
// text plus files [{filename, mime, base64, isImage}].
export function extractDataFiles(text) {
  const files = []
  const cleaned = String(text ?? "").replace(
    /(!?)\[([^\]]*)\]\(<?(data:([^;,]+);base64,([A-Za-z0-9+/=]+))>?\)/g,
    (_all, bang, label, _url, mime, base64) => {
      const isImage = mime.startsWith("image/")
      files.push({
        filename: safeFilename(label, mime, files.length),
        mime,
        base64,
        isImage,
        embed: bang === "!",
      })
      return ""
    },
  )
  return { text: cleaned.replace(/\n{3,}/g, "\n\n").trim(), files }
}

const EXT_BY_MIME = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav",
  "application/pdf": "pdf", "application/zip": "zip", "text/plain": "txt",
}

export function safeFilename(label, mime, index = 0) {
  let name = String(label ?? "").trim().replace(/^📎\s*/, "").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80)
  if (!name || name === "图片" || name === "文件" || name === "视频" || name === "音频") {
    name = `today-${index + 1}.${EXT_BY_MIME[mime] ?? "bin"}`
  } else if (!/\.[A-Za-z0-9]{1,8}$/.test(name)) {
    name = `${name}.${EXT_BY_MIME[mime] ?? "bin"}`
  }
  return name
}

// DSH tool delivery plan: write each file under today-deliver/, then
// one present with all paths. Only when the client declared both
// tools; images stay inline (device-proven in the Muse plugin),
// files/video go through tools.
export function deliveryPlan(files, toolNames) {
  const names = new Set(toolNames ?? [])
  if (!names.has("write") || !names.has("present")) return null
  // SVG 内嵌在 DSH 能显示但点不开（真机），走 write+present 交付
  const deliverable = (files ?? []).filter((f) => !f.isImage || f.mime === "image/svg+xml")
  if (!deliverable.length) return null
  const TEXT_MIMES = /^(text\/|image\/svg\+xml|application\/(json|xml|javascript))/
  const steps = deliverable.map((f) => ({
    name: "write",
    arguments: {
      file_path: `today-deliver/${f.filename}`,
      // DSH write 写的是文本原文：SVG/文本类必须解码，写 base64 打开是乱码/空白
      content: TEXT_MIMES.test(f.mime)
        ? Buffer.from(f.base64, "base64").toString("utf8")
        : f.base64,
    },
    path: `today-deliver/${f.filename}`,
  }))
  steps.push({
    name: "present",
    arguments: { files: steps.map((s) => s.path) },
    path: null,
  })
  return steps
}

export function toolCallId() {
  return `call_${randomUUID().replaceAll("-", "").slice(0, 24)}`
}

// Weather card (dsh-ui), ported from the Muse plugin: only fields
// actually present in the reply, never invented.
const WEATHER_INTENT_RE = /天气|气温|温度|下雨|降雨/
const WEATHER_CONDITION_RE = /晴转多云|多云转晴|晴|多云|阴|小雨|中雨|大雨|暴雨|阵雨|雷阵雨|小雪|中雪|大雪|雾|霾/
function weatherTemp(body, label) {
  const m = new RegExp(`${label}(?:气温|温度)?\\s*(-?\\d+(?:\\.\\d+)?)\\s*(?:°C|℃|度)`).exec(body)
  return m ? Number(m[1]) : null
}
export function weatherCardNote(prompt, text) {
  const ask = String(prompt ?? "")
  const body = String(text ?? "")
  if (!WEATHER_INTENT_RE.test(ask) || !body) return ""
  let high = weatherTemp(body, "最高")
  let low = weatherTemp(body, "最低")
  if (high === null || low === null) {
    const range = /(-?\d+(?:\.\d+)?)\s*[~～]\s*(-?\d+(?:\.\d+)?)\s*(?:°C|℃)/.exec(body)
    if (range) {
      low = low ?? Number(range[1])
      high = high ?? Number(range[2])
    }
  }
  const condition = WEATHER_CONDITION_RE.exec(body)?.[0] ?? ""
  if (!((high !== null && low !== null) || condition)) return ""
  const rain = /降雨概率\s*(\d+(?:\.\d+)?)\s*%/.exec(body)?.[1]
  const dateM = /(\d{1,2})月(\d{1,2})日/.exec(body)
  const date = dateM ? `${dateM[1]}/${dateM[2]}` : ""
  const place = /^(.{1,10}?)(?:今天|明天|后天|的)?(?:天气|气温)/.exec(ask.trim())?.[1]
    ?.replace(/^(?:请问|帮我查一下|查一下|看看)/, "").trim() ?? ""
  const when = /明天/.test(ask) ? "明天" : /后天/.test(ask) ? "后天" : /今天/.test(ask) ? "今天" : ""
  const titleParts = [
    [place, when].filter(Boolean).join(""),
    date,
    condition,
    high !== null && low !== null ? `${low}~${high}°C` : "",
  ].filter(Boolean)
  const metrics = []
  if (high !== null) metrics.push({ type: "metric", label: "最高", value: `${high}°C` })
  if (low !== null) metrics.push({ type: "metric", label: "最低", value: `${low}°C` })
  if (condition) metrics.push({ type: "metric", label: "天气", value: condition })
  if (high !== null && low !== null) {
    metrics.push({ type: "metric", label: "温差", value: `${Math.round((high - low) * 10) / 10}°` })
  }
  if (rain !== undefined) metrics.push({ type: "metric", label: "降雨概率", value: `${rain}%` })
  if (!metrics.length) return ""
  const view = { v: 2, type: "stack", title: titleParts.join(" ") || "天气", children: [{ type: "row", children: metrics }] }
  const json = JSON.stringify(view)
  if (json.length > 4096) return ""
  return "```dsh-ui\n" + json + "\n```"
}
