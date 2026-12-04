import { getAddress } from "viem";
import { describe, expect, it } from "vitest";
import { stockDeployment } from "@equitymesh/core/deployments";
import { wallets } from "../src/chain";
import { deploymentJson, type Ctx, type DeployState } from "../src/deploy";
import type { HederaEnv } from "../src/env";
import { amountsFor } from "../src/plan";

// throwaway test keys (well-known Foundry/Anvil accounts), never funded on Hedera
const env = {
  DEPLOYER_PRIVATE_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  BOT_PRIVATE_KEY: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  NOISE_TRADER_PRIVATE_KEY: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as HederaEnv;

const state: DeployState = {
  chainId: 296,
  ticker: "NVDA",
  priceE8: "18000000000",
  startBlock: 25_000_000,
  accounts: { deployer: "0.0.7001", bot: "0.0.7002", noise: "0.0.7003" },
  tokens: {
    quote: { id: "0.0.7101", address: "0x0000000000000000000000000000000000001bbd" },
    stock: { id: "0.0.7102", address: "0x0000000000000000000000000000000000001bbe" },
  },
  oracles: { stock: "0x00000000000000000000000000000000000c0001", native: "0x00000000000000000000000000000000000c0002" },
  companion: "0x00000000000000000000000000000000000c0003",
  pool: "0x00000000000000000000000000000000005c0001",
  associated: {},
  txs: [],
};

describe("deployment file", () => {
  it("writes a saucerswap-v2 deployment the bot and indexer accept", () => {
    const ctx = { env, w: wallets(env), state, amounts: amountsFor(180_00000000n) } as unknown as Ctx;
    const d = deploymentJson(ctx);
    expect(d.venueType).toBe("saucerswap-v2");
    expect(d.bot).toBe(ctx.w.bot.account.address);
    expect(d.venueLimits).toEqual({ paused: false, maxQuotePerSwap: "25000000000", maxStockPerSwap: "15277777776" });
    const nvda = stockDeployment(d, "NVDA")!;
    expect(nvda.venueType).toBe("saucerswap-v2");
    // mUSDT was created first: lower token id -> lower address -> currency0
    expect(nvda).toMatchObject({ stockDecimals: 8, stockIsCurrency0: false, currency0: getAddress(state.tokens.quote!.address), addedAtBlock: 25_000_000 });
  });

  it("refuses to write an incomplete deployment", () => {
    const ctx = { env, w: wallets(env), state: { ...state, pool: undefined }, amounts: amountsFor(180_00000000n) } as unknown as Ctx;
    expect(() => deploymentJson(ctx)).toThrow(/incomplete/);
  });
});
