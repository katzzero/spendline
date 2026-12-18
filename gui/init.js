const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

// Window half: a button that opens the SpendLine window (modal dialog).
// No panel is registered, so the session's side region is untouched.
// Config, stats and the auto-compact toggle come from the server part over RPC.
module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Dialog = ctx.GetService("Dialog")
  const changed = ctx.CreateSignal()
  let config = null
  let stats = null
  let error = null
  let focus = ""

  const fmt = (n) => {
    n = n || 0
    return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n))
  }
  const pct = (n) => `${((n || 0) * 100).toFixed(0)}%`
  const dot = { ok: "🟢", warn: "🟠", floor: "🔴", idle: "⚪" }

  // RpcAsync may hand back the HTTP envelope ({ output: ... }) or the output
  // itself, depending on the host version: accept both.
  const unwrap = (raw) =>
    raw && typeof raw === "object" && raw.output && typeof raw.output === "object" ? raw.output : raw

  const settle = (res, set) => {
    if (res.ok) {
      set(unwrap(res.json))
      error = null
    } else {
      error = `rpc failed: ${res.status ?? "unknown"}`
    }
    changed.Fire()
  }

  const refreshConfig = () =>
    task.spawn(async () => settle(await Server.RpcAsync("spendline", "getConfig", {}), (v) => (config = v)))

  const refreshStats = () =>
    task.spawn(async () =>
      settle(
        await Server.RpcAsync("spendline", "getStats", focus ? { session: focus } : {}),
        (v) => (stats = v),
      ),
    )

  const refresh = () => {
    refreshConfig()
    refreshStats()
  }

  const setAuto = (enabled) =>
    task.spawn(async () =>
      settle(await Server.RpcAsync("spendline", "setAutoCompact", { enabled }), (v) => (config = v)),
    )

  const setCompact = (patch) =>
    task.spawn(async () =>
      settle(await Server.RpcAsync("spendline", "setCompactConfig", patch), (v) => (config = v)),
    )

  const open = () => {
    const routed = Sessions.Routed()
    focus = routed ? routed.id : ""
    refresh()
    Dialog.Open("spendline")
  }

  ctx.AddCommand({
    id: "open",
    title: "SpendLine: Open",
    bind: "mod+shift+l",
    slash: { name: "spendline" },
    run: open,
  })

  ctx.AddComposerPill({
    id: "open",
    order: 10,
    show: () => ({ label: "SpendLine", title: "Token spend and prompt-cache status" }),
    run: open,
  })

  ctx.AddDialog({
    id: "spendline",
    title: "SpendLine",
    size: "tall",
    render: (view) =>
      view.Memo("dialog", changed.Version(), () => {
        const rows = []
        if (error) rows.push(ui.text(error, { size: 12, color: "status-danger" }))

        if (stats) {
          rows.push(
            ui.row({ gap: 8, align: "center" }, [
              ui.text(`${dot[stats.level] ?? "⚪"} session hit ${pct(stats.hit)}`, { size: 13 }),
              ui.text(`${stats.calls} calls · ctx ${fmt(stats.ctxAvg)}`, { size: 12, color: "text-weak" }),
              ui.spacer(),
              ui.button({ text: "Refresh", size: "small", onPress: view.Handler(() => refresh()) }),
            ]),
          )
          rows.push(
            ui.text(`new ${fmt(stats.newTokens)} · cache read ${fmt(stats.cacheRead)}`, {
              size: 12,
              color: "text-weak",
            }),
          )
          rows.push(
            ui.text(
              `today ${fmt(stats.todayNew)} new · ${pct(stats.todayHit)} hit · ${stats.todayCalls} calls · go ${fmt(stats.goBudgetToday)}/${fmt(stats.dailyBudgetGo)}`,
              { size: 12, color: "text-weak" },
            ),
          )
        } else {
          rows.push(ui.text("loading…", { size: 12, color: "text-weak" }))
        }

        rows.push(ui.divider())

        rows.push(
          ui.row({ gap: 8, align: "center" }, [
            ui.switch({
              checked: !!(config && config.autoCompact),
              onChange: view.Handler((event) => setAuto(!!event.checked)),
            }),
            ui.text(`auto-compact ${config && config.autoCompact ? "ON" : "OFF"}`, { size: 13 }),
          ]),
        )

        if (config) {
          rows.push(
            ui.row({ gap: 8 }, [
              ui.select({
                value: String(config.compactHit ?? 0.1),
                options: [
                  { value: "0.05", label: "hit < 5%" },
                  { value: "0.1", label: "hit < 10%" },
                  { value: "0.15", label: "hit < 15%" },
                  { value: "0.2", label: "hit < 20%" },
                  { value: "0.25", label: "hit < 25%" },
                ],
                onChange: view.Handler((event) => setCompact({ compactHit: Number(event.value) })),
              }),
              ui.select({
                value: String(config.compactCtx ?? 0),
                options: [
                  { value: "0", label: "ctx off" },
                  { value: "150000", label: "ctx > 150K" },
                  { value: "250000", label: "ctx > 250K" },
                  { value: "400000", label: "ctx > 400K" },
                ],
                onChange: view.Handler((event) => setCompact({ compactCtx: Number(event.value) })),
              }),
            ]),
          )
          rows.push(
            ui.text(
              `warn ${pct(config.warn)} · floor ${pct(config.floor)} · window ${config.window} · min ctx ${fmt(config.minCtx)}`,
              { size: 11, color: "text-weak" },
            ),
          )
          rows.push(
            ui.text("threshold changes apply to this run; set options in opencode.json to persist", {
              size: 11,
              color: "text-weak",
            }),
          )
        }

        return ui.col({ w: "full", pad: 12, gap: 8 }, rows)
      }),
  })
})
