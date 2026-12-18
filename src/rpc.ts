import { Rpc } from "@opencode/plugin/rpc"

// Literal schemas (as const) so they narrow to JsonSchema instead of
// { type: string } - the RPC registry only accepts portable schemas.
const configSchema = {
  type: "object",
  properties: {
    autoCompact: { type: "boolean" },
    compactHit: { type: "number" },
    compactCtx: { type: "number" },
    warn: { type: "number" },
    floor: { type: "number" },
    window: { type: "number" },
    minCtx: { type: "number" },
    dailyBudgetGo: { type: "number" },
  },
  required: ["autoCompact", "compactHit", "compactCtx", "warn", "floor", "window", "minCtx", "dailyBudgetGo"],
  additionalProperties: false,
} as const

const statsSchema = {
  type: "object",
  properties: {
    level: { type: "string" },
    hit: { type: "number" },
    ctxAvg: { type: "number" },
    calls: { type: "number" },
    newTokens: { type: "number" },
    cacheRead: { type: "number" },
    todayNew: { type: "number" },
    todayCacheRead: { type: "number" },
    todayHit: { type: "number" },
    todayCalls: { type: "number" },
    goBudgetToday: { type: "number" },
    dailyBudgetGo: { type: "number" },
    appHit: { type: "number" },
    appNewTokens: { type: "number" },
    appCacheRead: { type: "number" },
    model: { type: "string" },
    free: { type: "boolean" },
    quota: { type: "array", items: { type: "string" } },
    quotaAt: { type: "number" },
  },
  required: [
    "level",
    "hit",
    "ctxAvg",
    "calls",
    "newTokens",
    "cacheRead",
    "todayNew",
    "todayCacheRead",
    "todayHit",
    "todayCalls",
    "goBudgetToday",
    "dailyBudgetGo",
    "appHit",
    "appNewTokens",
    "appCacheRead",
    "model",
    "free",
    "quota",
    "quotaAt",
  ],
  additionalProperties: false,
} as const

export const Spendline = Rpc.define({
  id: "spendline",
  methods: {
    getConfig: {
      input: { type: "object", additionalProperties: false },
      output: configSchema,
    },
    setAutoCompact: {
      input: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: configSchema,
    },
    setCompactConfig: {
      input: {
        type: "object",
        properties: {
          compactHit: { type: "number" },
          compactCtx: { type: "number" },
        },
        additionalProperties: false,
      },
      output: configSchema,
    },
    getStats: {
      input: {
        type: "object",
        properties: { session: { type: "string" } },
        additionalProperties: false,
      },
      output: statsSchema,
    },
  },
  events: {
    configChanged: { schema: configSchema },
  },
})
