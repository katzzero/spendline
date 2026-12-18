import { Plugin } from "@opencode/plugin"
import { Spendline } from "./rpc.js"

/**
 * SpendLine - token spend and prompt-cache monitor.
 *
 * Principle: never spend tokens to save tokens. Everything here is local
 * counting of server events; no extra model calls are ever made, and nothing
 * is injected into a session. The status lives in the panel (and in the
 * spend_stats report until the panel is live).
 */
export type SpendlineOptions = {
  /** rolling window size (calls) used for the cache status */
  window?: number
  /** ignore calls whose context (input + cache.read) is below this */
  minCtx?: number
  /** cache hit fraction below which a session is marked warn */
  warn?: number
  /** hard floor that marks a session as critical */
  floor?: number
  /** providers that get cache status (cloud only; local ollama is free) */
  providers?: string[]
  /** daily new-token budget for the OpenCode Go plan (0 disables the line) */
  dailyBudgetGo?: number
  /** compact automatically when a monitored session reaches the floor */
  autoCompact?: boolean
  /** compact when the rolling cache hit falls below this (default: floor) */
  compactHit?: number
  /** compact when the rolling average context exceeds this, 0 disables it */
  compactCtx?: number
}

type Usage = {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

type Step = Usage & {
  ts: number
  provider: string
  model: string
}

type Level = "ok" | "warn" | "floor" | "idle"

const empty = (): Usage => ({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 })

const add = (a: Usage, b: Usage) => {
  a.input += b.input
  a.output += b.output
  a.reasoning += b.reasoning
  a.cacheRead += b.cacheRead
  a.cacheWrite += b.cacheWrite
  a.cost += b.cost
}

/** cache hit fraction: cacheRead / (cacheRead + cacheWrite + inputRaw) */
const hit = (u: Usage) => {
  const denom = u.input + u.cacheRead + u.cacheWrite
  return denom > 0 ? u.cacheRead / denom : 0
}

const fmt = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n))

const day = (ts: number) => new Date(ts).toISOString().slice(0, 10)

const badge: Record<Level, string> = { ok: "🟢", warn: "🟠", floor: "🔴", idle: "⚪" }

export default Plugin.define({
  id: "spendline",
  async setup(ctx) {
    const o = (ctx.options ?? {}) as SpendlineOptions
    const cfg = {
      window: o.window ?? 20,
      minCtx: o.minCtx ?? 20_000,
      warn: o.warn ?? 0.6,
      floor: o.floor ?? 0.12,
      providers: o.providers ?? ["opencode-go", "openrouter"],
      dailyBudgetGo: o.dailyBudgetGo ?? 25_000_000,
      compactHit: o.compactHit ?? 0.1,
      compactCtx: o.compactCtx ?? 0,
    }

    let autoCompact = o.autoCompact ?? false
    const lastCompact = new Map<string, number>()
    const configOut = () => ({
      autoCompact,
      compactHit: cfg.compactHit,
      compactCtx: cfg.compactCtx,
      warn: cfg.warn,
      floor: cfg.floor,
      window: cfg.window,
      minCtx: cfg.minCtx,
      dailyBudgetGo: cfg.dailyBudgetGo,
    })

    const rpcRegistration = await ctx.rpc.register(Spendline, {
      getConfig: async () => configOut(),
      setAutoCompact: async (input) => {
        autoCompact = (input as { enabled: boolean }).enabled
        const out = configOut()
        await rpcRegistration.events.emit("configChanged", out)
        return out
      },
      setCompactConfig: async (input) => {
        const patch = input as { compactHit?: number; compactCtx?: number }
        if (typeof patch.compactHit === "number") cfg.compactHit = Math.min(Math.max(patch.compactHit, 0), 1)
        if (typeof patch.compactCtx === "number") cfg.compactCtx = Math.max(patch.compactCtx, 0)
        const out = configOut()
        await rpcRegistration.events.emit("configChanged", out)
        return out
      },
      getStats: async (input) => {
        const focus = (input as { session?: string }).session
        const today = day(Date.now())
        const todayAgg = { ...empty(), calls: 0 }
        for (const [k, v] of days) {
          if (!k.startsWith(today)) continue
          add(todayAgg, v)
          todayAgg.calls += v.calls
        }
        let level: Level = "idle"
        let h = 0
        let ctxAvg = 0
        let calls = 0
        let newTokens = 0
        let cacheRead = 0
        const s = focus ? sessions.get(focus) : undefined
        if (s) {
          const st = statusOf(s)
          const agg = empty()
          s.steps.forEach((x) => add(agg, x))
          level = st.level
          h = st.hit
          ctxAvg = st.ctxAvg
          calls = st.calls
          newTokens = agg.input + agg.output + agg.reasoning
          cacheRead = agg.cacheRead
        }
        const go = days.get(`${today}|opencode-go`)
        // the app's own cumulative numbers (same source the Context page shows)
        let appHit = 0
        let appNewTokens = 0
        let appCacheRead = 0
        let model = ""
        let free = false
        if (focus) {
          const info = await ctx.session.get({ sessionID: focus }).catch(() => undefined)
          if (info) {
            const t = info.tokens
            appHit = hit({ ...empty(), input: t.input, cacheRead: t.cache.read, cacheWrite: t.cache.write })
            appNewTokens = t.input + t.output + t.reasoning
            appCacheRead = t.cache.read
            model = `${info.model?.providerID ?? "?"}/${info.model?.id ?? "?"}`
            const registry = await ctx.model.list().catch(() => undefined)
            const m = registry?.data.find(
              (x) => x.providerID === info.model?.providerID && x.modelID === info.model?.id,
            )
            free = !!m && m.cost.every((c) => !c.input && !c.output && !c.cache.read && !c.cache.write)
          }
        }
        return {
          level: level as string,
          hit: h,
          ctxAvg,
          calls,
          newTokens,
          cacheRead,
          todayNew: todayAgg.input + todayAgg.output + todayAgg.reasoning,
          todayCacheRead: todayAgg.cacheRead,
          todayHit: hit(todayAgg),
          todayCalls: todayAgg.calls,
          goBudgetToday: go ? go.input + go.output + go.reasoning : 0,
          dailyBudgetGo: cfg.dailyBudgetGo,
          appHit,
          appNewTokens,
          appCacheRead,
          model,
          free,
          quota: quotaLines(),
          quotaAt: quotaLimit?.at ?? quota?.at ?? 0,
        }
      },
    })

    type SessionState = { provider: string; model: string; title: string; steps: Step[] }
    const sessions = new Map<string, SessionState>()
    const days = new Map<string, Usage & { calls: number }>()

    // restore aggregates persisted by a previous instance (same plugin storage)
    const saved = (await ctx.storage.get("days").catch(() => undefined)) as
      | Record<string, Usage & { calls: number }>
      | undefined
    if (saved) for (const [k, v] of Object.entries(saved)) days.set(k, v)

    const persist = () => {
      const cutoff = day(Date.now() - 14 * 86_400_000)
      for (const k of [...days.keys()]) if (k.slice(0, 10) < cutoff) days.delete(k)
      const obj: Record<string, Usage & { calls: number }> = {}
      for (const [k, v] of days) obj[k] = v
      void ctx.storage.set("days", obj).catch(() => {})
    }

    // write at most once a minute: steps only mark the aggregates dirty
    let dirty = false
    const flushTimer = setInterval(() => {
      if (!dirty) return
      dirty = false
      persist()
    }, 60_000)

    const state = (id: string): SessionState => {
      let s = sessions.get(id)
      if (!s) {
        s = { provider: "?", model: "?", title: "", steps: [] }
        sessions.set(id, s)
      }
      return s
    }

    /** rolling-window status of one session, as the panel would render it */
    const statusOf = (s: SessionState) => {
      const recent = s.steps.slice(-cfg.window).filter((x) => x.input + x.cacheRead >= cfg.minCtx)
      const agg = empty()
      recent.forEach((x) => add(agg, x))
      const h = hit(agg)
      const monitored = recent.length > 0 && cfg.providers.includes(recent[recent.length - 1]!.provider)
      let level: Level = "idle"
      if (monitored) level = h < cfg.floor ? "floor" : h < cfg.warn ? "warn" : "ok"
      const ctxAvg = recent.length ? (agg.input + agg.cacheRead) / recent.length : 0
      return { level, hit: h, ctxAvg, calls: recent.length }
    }

    // latest rate-limit snapshot from a Go response (5h/week/month windows)
    let quota: { at: number; headers: Record<string, string> } | undefined
    // latest Go limit rejection (429): the provider reports the window and reset
    let quotaLimit:
      | { at: number; limitName: string; message: string; retryAfterMs: number; status: number }
      | undefined

    // restore the quota state persisted by a previous instance
    quota = ((await ctx.storage.get("quotaHeaders").catch(() => undefined)) as typeof quota) ?? undefined
    quotaLimit = ((await ctx.storage.get("quotaLimit").catch(() => undefined)) as typeof quotaLimit) ?? undefined

    const duration = (ms: number) => {
      const d = Math.floor(ms / 86_400_000)
      const h = Math.floor((ms % 86_400_000) / 3_600_000)
      const min = Math.floor((ms % 3_600_000) / 60_000)
      return [d ? `${d}d` : "", h ? `${h}h` : "", min ? `${min}m` : ""].filter(Boolean).join(" ") || "<1m"
    }

    const captureLimit = (err: {
      type?: string
      message?: string
      status?: number
      retryAfterMs?: number
      response?: { body?: string }
    }) => {
      if (err.status !== 429 && !String(err.type ?? "").includes("limit")) return
      let limitName = ""
      let bodyMessage = ""
      try {
        const parsed = JSON.parse(err.response?.body ?? "{}") as {
          error?: { message?: string }
          metadata?: { limitName?: string }
        }
        limitName = parsed.metadata?.limitName ?? ""
        bodyMessage = parsed.error?.message ?? ""
      } catch {
        // body is not JSON: keep the structured message
      }
      const raw = bodyMessage || err.message || ""
      quotaLimit = {
        at: Date.now(),
        limitName,
        message: raw.length > 140 ? `${raw.slice(0, 139).trimEnd()}…` : raw,
        retryAfterMs: err.retryAfterMs ?? 0,
        status: err.status ?? 0,
      }
      void ctx.storage.set("quotaLimit", quotaLimit).catch(() => {})
    }

    const quotaLines = () => {
      if (quotaLimit) {
        const resetAt = quotaLimit.retryAfterMs ? quotaLimit.at + quotaLimit.retryAfterMs : 0
        const now = Date.now()
        return [
          `${quotaLimit.limitName || "go"} limit reached (HTTP ${quotaLimit.status})`,
          ...(resetAt
            ? [
                resetAt > now
                  ? `resets in ${duration(resetAt - now)} · ${new Date(resetAt).toLocaleString()}`
                  : `reset at ${new Date(resetAt).toLocaleString()} (passed - state may be stale)`,
              ]
            : []),
          ...(quotaLimit.message ? [quotaLimit.message] : []),
        ]
      }
      if (!quota) return []
      const h = quota.headers
      const lines: string[] = []
      for (const [k, v] of Object.entries(h)) {
        const u = k.match(/ratelimit-unified-(.+)-utilization$/)
        if (u) {
          const reset = h[k.replace("utilization", "reset")]
          const resetTxt = reset ? ` · reset ${reset}` : ""
          lines.push(`${u[1]}: ${(Number(v) * 100).toFixed(0)}% used${resetTxt}`)
          continue
        }
        const rl = k.match(/x-ratelimit-(limit|remaining|reset)-(.+)$/)
        if (rl) {
          const [, field, win] = rl
          lines.push(`${win}: ${field} ${v}`)
        }
      }
      return lines.length ? lines : Object.entries(h).slice(0, 8).map(([k, v]) => `${k}: ${v}`)
    }

    const quotaHook = await ctx.session.hook("http.response", (event) => {
      if (event.model.providerID !== "opencode-go") return
      const headers: Record<string, string> = {}
      event.response.headers.forEach((value, key) => {
        if (/ratelimit|quota/i.test(key)) headers[key.toLowerCase()] = value
      })
      if (Object.keys(headers).length) {
        quota = { at: Date.now(), headers }
        void ctx.storage.set("quotaHeaders", quota).catch(() => {})
      }
    })

    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: ["session.model.selected", "session.step.ended", "session.step.failed"],
        signal: controller.signal,
      })) {
        if (event.type === "session.model.selected") {
          const s = state(event.data.sessionID)
          s.provider = event.data.model.providerID
          s.model = event.data.model.id
          continue
        }
        const data = event.data as {
          sessionID: string
          cost?: number
          error?: {
            type?: string
            message?: string
            status?: number
            retryAfterMs?: number
            response?: { body?: string }
          }
          tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
        }
        if (event.type === "session.step.failed" && data.error) captureLimit(data.error)
        if (!data.tokens) continue
        const s = state(data.sessionID)
        if (s.provider === "?") {
          // session already running before this plugin instance loaded: resolve from the session
          const info = await ctx.session.get({ sessionID: data.sessionID }).catch(() => undefined)
          if (info) {
            s.provider = info.model?.providerID ?? s.provider
            s.model = info.model?.id ?? s.model
            s.title = info.title ?? s.title
          }
        }
        const step: Step = {
          ts: event.created,
          provider: s.provider,
          model: s.model,
          input: data.tokens.input,
          output: data.tokens.output,
          reasoning: data.tokens.reasoning,
          cacheRead: data.tokens.cache.read,
          cacheWrite: data.tokens.cache.write,
          cost: data.cost ?? 0,
        }
        s.steps.push(step)
        if (s.steps.length > 200) s.steps.shift()
        const key = `${day(step.ts)}|${step.provider}`
        let d = days.get(key)
        if (!d) {
          d = { ...empty(), calls: 0 }
          days.set(key, d)
        }
        add(d, step)
        d.calls++
        dirty = true
        const st = statusOf(s)
        if (autoCompact && st.calls >= 3) {
          const overCtx = cfg.compactCtx > 0 && st.ctxAvg >= cfg.compactCtx
          const underHit = st.level !== "idle" && st.hit < cfg.compactHit
          const now = Date.now()
          if ((overCtx || underHit) && now - (lastCompact.get(data.sessionID) ?? 0) > 10 * 60_000) {
            lastCompact.set(data.sessionID, now)
            void ctx.session.compact({ sessionID: data.sessionID, delivery: "queue" }).catch(() => {})
          }
        }
      }
    })().catch((err) => {
      if (!controller.signal.aborted) console.error("spendline: event loop failed", err)
    })

    // spend_stats: the report is available from any session, no GUI needed.
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "spend_stats",
        description:
          "Token spend and prompt-cache report for this OpenCode instance: per-session rolling cache hit, " +
          "per-day/per-provider aggregates, Go budget and free models available now. " +
          "Use it to answer 'how many tokens did I spend today', 'is the cache failing', 'which models are free'.",
        input: {
          type: "object",
          properties: {
            session: { type: "string", description: "Optional session id to focus the session list" },
          },
          additionalProperties: false,
        },
        options: { codemode: true },
        execute: async (input: unknown) => {
          const focus = (input as { session?: string } | undefined)?.session
          const models = await ctx.model.list().catch(() => undefined)
          const free = (models?.data ?? [])
            .filter((m) => m.cost.every((c) => !c.input && !c.output && !c.cache.read && !c.cache.write))
            .map((m) => `${m.providerID}/${m.modelID}`)
          const freeSet = new Set(free)

          const today = day(Date.now())
          const todayRows = [...days.entries()]
            .filter(([k]) => k.startsWith(today))
            .map(([k, v]) => {
              const [d, provider] = k.split("|")
              const h = hit(v)
              return `${d} ${provider}: calls=${v.calls} new=${fmt(v.input + v.output + v.reasoning)} ` +
                `cacheRead=${fmt(v.cacheRead)} hit=${(h * 100).toFixed(1)}% cost=$${v.cost.toFixed(4)}`
            })

          const go = days.get(`${today}|opencode-go`)
          const goNew = go ? go.input + go.output + go.reasoning : 0
          const budgetLine =
            cfg.dailyBudgetGo > 0
              ? `go budget today: ${fmt(goNew)} / ${fmt(cfg.dailyBudgetGo)} (${((goNew / cfg.dailyBudgetGo) * 100).toFixed(0)}%)`
              : undefined

          const sessRows = [...sessions.entries()]
            .filter(([id]) => !focus || id === focus)
            .slice(0, 20)
            .map(([id, s]) => {
              const agg = empty()
              s.steps.forEach((x) => add(agg, x))
              const st = statusOf(s)
              const label = (s.title || `${id.slice(0, 20)}…`).slice(0, 28)
              const isFree = freeSet.has(`${s.provider}/${s.model}`)
              return `${badge[st.level]} ${label} ${s.provider}/${s.model}${isFree ? " (free)" : ""}: calls=${st.calls} ` +
                `ctx-avg=${fmt(st.ctxAvg)} hit=${(st.hit * 100).toFixed(1)}% new=${fmt(agg.input + agg.output + agg.reasoning)}`
            })

          const lines = [
            `SpendLine report ${new Date().toISOString()}`,
            `free models available: ${freeSet.size}`,
            ...(budgetLine ? [budgetLine] : []),
            "",
            "today:",
            ...(todayRows.length ? todayRows : ["(no usage recorded by this plugin instance yet)"]),
            "",
            "sessions:",
            ...(sessRows.length ? sessRows : ["(none)"]),
          ]
          return { content: lines.join("\n") }
        },
      })
    })

    return () => {
      controller.abort()
      clearInterval(flushTimer)
      if (dirty) persist()
      void quotaHook.dispose().catch(() => {})
    }
  },
})
