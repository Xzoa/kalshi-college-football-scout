import { z } from "zod";
import { dollarsToUnits, type StrategySettings } from "./strategy.ts";

// Money in this public configuration is in dollars. Internal price math uses
// integer $0.0001 units; quantities use integer hundredths of a contract.
const dollarPrice = z.number().finite().min(0.0001).max(0.9999)
  .refine(value => /^\d+(?:\.\d{1,4})?$/.test(String(value)), "Use at most four decimal places");
const gain = z.number().finite().min(0).max(0.9999)
  .refine(value => /^\d+(?:\.\d{1,4})?$/.test(String(value)), "Use at most four decimal places");
const multiple = z.number().finite().gt(1).max(1_000)
  .refine(value => /^\d+(?:\.\d{1,4})?$/.test(String(value)), "Use at most four decimal places");
const fraction = z.number().finite().gt(0).max(1)
  .refine(value => /^\d+(?:\.\d{1,4})?$/.test(String(value)), "Use at most four decimal places");

const levelSchema = z.object({
  fraction,
  entry_multiple: multiple.optional(),
  absolute_price: dollarPrice.optional(),
  min_absolute_gain: gain.optional(),
  runner: z.boolean().optional(),
}).strict().superRefine((level, ctx) => {
  if (!level.runner && level.entry_multiple === undefined && level.absolute_price === undefined && !level.min_absolute_gain)
    ctx.addIssue({ code: "custom", message: "A profit level needs a multiple, absolute price, or positive absolute gain" });
  if (level.runner && (level.entry_multiple !== undefined || level.absolute_price !== undefined || level.min_absolute_gain !== undefined))
    ctx.addIssue({ code: "custom", message: "Configure runner targets with the runner settings" });
});

export const strategyConfigSchema = z.object({
  min_entry_price: dollarPrice.refine(value => value >= 0.01 && value <= 0.10, "Entry prices must be from $0.01 through $0.10").default(0.01),
  max_entry_price: dollarPrice.refine(value => value >= 0.01 && value <= 0.10, "Entry prices must be from $0.01 through $0.10").default(0.10),
  entry_window_start_minutes: z.number().int().min(1).max(1_440).default(60),
  entry_window_end_minutes: z.number().int().min(0).max(1_439).default(5),
  near_kickoff_grace_minutes: z.number().int().min(0).max(15).default(0),
  // Null inherits the existing risk budget. A value can only tighten that budget.
  max_position_cost: z.number().finite().positive().max(1_000_000)
    .refine(value => /^\d+(?:\.\d{1,4})?$/.test(String(value)), "Use at most four decimal places").nullable().default(null),
  max_simultaneous_positions: z.number().int().min(1).max(10_000).nullable().default(null),
  take_profit_levels: z.array(levelSchema).min(1).max(20).default([
    { fraction: 0.25, entry_multiple: 1.75 },
    { fraction: 0.35, entry_multiple: 2.50 },
    { fraction: 0.25, entry_multiple: 4.00 },
    { fraction: 0.15, runner: true },
  ]),
  runner_exit_mode: z.enum(["fixed_target", "trailing", "halftime", "hold_through_game"]).default("halftime"),
  runner_entry_multiple: multiple.default(8),
  runner_absolute_price: dollarPrice.nullable().default(null),
  runner_trailing_activation_multiple: multiple.default(2),
  runner_trailing_drawdown: z.number().finite().gt(0).lt(1).default(0.25),
  halftime_exit_enabled: z.boolean().default(true),
  halftime_exit_mode: z.enum(["marketable_limit", "best_bid", "aggressive_limit", "leave_open"]).default("marketable_limit"),
  halftime_exit_seconds_remaining: z.number().int().min(0).max(900).default(120),
  halftime_limit_price: dollarPrice.default(0.01),
  halftime_retry_seconds: z.number().int().min(1).max(3_600).default(30),
  repricing_enabled: z.boolean().default(false),
  repricing_interval_seconds: z.number().int().min(1).max(3_600).default(30),
  minimum_replacement_seconds: z.number().int().min(1).max(3_600).default(15),
  minimum_price_improvement: gain.default(0.01),
  trailing_enabled: z.boolean().default(false),
  trailing_activation_multiple: multiple.default(2),
  trailing_drawdown: z.number().finite().gt(0).lt(1).default(0.25),
  stop_loss_enabled: z.boolean().default(false),
  stop_loss_drawdown: z.number().finite().gt(0).lt(1).default(0.50),
}).strict().superRefine((config, ctx) => {
  if (config.min_entry_price > config.max_entry_price)
    ctx.addIssue({ code: "custom", path: ["max_entry_price"], message: "Maximum entry price must be at least the minimum" });
  if (config.entry_window_end_minutes >= config.entry_window_start_minutes)
    ctx.addIssue({ code: "custom", path: ["entry_window_end_minutes"], message: "Entry window end must be smaller than its start" });
  if (config.near_kickoff_grace_minutes > 0 && config.entry_window_end_minutes !== 0)
    ctx.addIssue({ code: "custom", path: ["entry_window_end_minutes"], message: "Set entry window end to zero to allow entries near kickoff" });
  const allocation = config.take_profit_levels.reduce((sum, level) => sum + Math.round(level.fraction * 10_000), 0);
  if (allocation !== 10_000)
    ctx.addIssue({ code: "custom", path: ["take_profit_levels"], message: "Profit level fractions must add up to 1 (100%)" });
  if (config.take_profit_levels.filter(level => level.runner).length > 1)
    ctx.addIssue({ code: "custom", path: ["take_profit_levels"], message: "Use at most one runner level" });
});

export type StrategyConfig = z.infer<typeof strategyConfigSchema>;
export type TakeProfitLevel = StrategyConfig["take_profit_levels"][number];

/** Strict parsing also prevents a misspelled or unrecognized liquidity filter. */
export function parseStrategyConfig(value: unknown): StrategyConfig {
  return strategyConfigSchema.parse(value);
}

export const DEFAULT_STRATEGY_CONFIG: Readonly<StrategyConfig> = Object.freeze(parseStrategyConfig({}));

/** Entry controls only; existing bankroll and daily-loss settings remain authoritative. */
export function strategySettings(config: StrategyConfig): Partial<StrategySettings> {
  return {
    minEntryPrice: dollarsToUnits(String(config.min_entry_price)),
    maxEntryPrice: dollarsToUnits(String(config.max_entry_price)),
    entryWindowStartMinutes: config.entry_window_start_minutes,
    entryWindowEndMinutes: config.entry_window_end_minutes,
    nearKickoffGraceMinutes: config.near_kickoff_grace_minutes,
    maxSimultaneousPositions: config.max_simultaneous_positions ?? 0,
    exitSecondsRemaining: config.halftime_exit_seconds_remaining,
  };
}
