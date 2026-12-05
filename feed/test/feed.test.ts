import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { feedProcessEnv, loadFeedEnv, signers } from "../src/config";
import { buildSeed, e8ToDecimal, readOracles, writeOracle } from "../src/seed";

// throwaway Anvil keys, never funded
const KEYS = {
  DEPLOYER_PRIVATE_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  BOT_PRIVATE_KEY: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  NOISE_TRADER_PRIVATE_KEY: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const;
const ADMIN = { username: "admin", password: "p".repeat(12), apiKey: "k".repeat(16), sessionSecret: "s".repeat(32), file: null };

describe("settings", () => {
  it("defaults to a 10 minute heartbeat, 50 bps, simulation on-chain, 1 h contract max age", () => {
    const env = loadFeedEnv(KEYS, []);
    expect(env).toMatchObject({ HEARTBEAT_MS: 600_000, DEVIATION_THRESHOLD_BPS: 50, POLLING_INTERVAL_MS: 30_000, ALLOW_SIMULATION_ONCHAIN: "true", FEED_ORACLE_MAX_AGE_SEC: 3600, FEED_UPDATER: "deployer" });
  });

  it("lets feed/.env and the shell override them (shell wins)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "feedenv-"));
    const file = path.join(dir, ".env");
    writeFileSync(file, "HEARTBEAT_MS=120000\nDEVIATION_THRESHOLD_BPS=25\n");
    const env = loadFeedEnv({ ...KEYS, DEVIATION_THRESHOLD_BPS: "100" }, [file]);
    expect(env.HEARTBEAT_MS).toBe(120_000);
    expect(env.DEVIATION_THRESHOLD_BPS).toBe(100);
  });

  it("maps our wallets onto the feed's roles: updater + admin + manager = deployer by default", () => {
    const env = loadFeedEnv(KEYS, []);
    const out = feedProcessEnv(env, ADMIN);
    expect(out.ORACLE_UPDATER_PRIVATE_KEY).toBe(KEYS.DEPLOYER_PRIVATE_KEY); // own wallet: never shares a nonce with the bot
    expect(feedProcessEnv(loadFeedEnv({ ...KEYS, FEED_UPDATER: "bot" }, []), ADMIN).ORACLE_UPDATER_PRIVATE_KEY).toBe(KEYS.BOT_PRIVATE_KEY);
    expect(out.ASSET_MANAGER_PRIVATE_KEY).toBe(KEYS.DEPLOYER_PRIVATE_KEY);
    expect(out.ORACLE_ADMIN_ADDRESS).toBe(privateKeyToAccount(KEYS.DEPLOYER_PRIVATE_KEY).address);
    expect(out.DEMO_MODE).toBe("false");
    expect(out.UNICHAIN_SEPOLIA_RPC_URL).toBe("https://sepolia.unichain.org"); // public default when unset
    expect(signers(loadFeedEnv({ ...KEYS, FEED_UPDATER: "noise" }, [])).updater.address).toBe(privateKeyToAccount(KEYS.NOISE_TRADER_PRIVATE_KEY).address);
  });
});

describe("seed", () => {
  const stocks = [
    { ticker: "NVDA", tokens: { 84532: "0x37eC248BE66e45181D1Fe7e51B09fe1e4750737c", 1301: "0x00000000000000000000000000000000000000a1" } },
    { ticker: "ZM", tokens: { 84532: "0x00000000000000000000000000000000000000b1" } },
  ] as const;

  it("formats prices the way the feed parses them", () => {
    expect(e8ToDecimal(181_25000000n)).toBe("181.25");
    expect(e8ToDecimal(80_00000000n)).toBe("80");
    expect(e8ToDecimal(1n)).toBe("0.00000001");
  });

  it("lists every ticker, but chains and token bindings only where a PriceOracle exists", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "oracles-"));
    const file = path.join(dir, "oracles.json");
    writeOracle(84532, { address: "0x00000000000000000000000000000000000fee01", fromBlock: 5, admin: "a", updater: "u", manager: "m", maxPriceAge: 3600, deployTx: "0x1" }, file);
    const oracles = readOracles(file);
    const seed = buildSeed(stocks.map((s) => ({ ticker: s.ticker, tokens: { ...s.tokens } })), { NVDA: 180_00000000n, ZM: 80_50000000n }, oracles);
    expect(seed.assets).toEqual([
      { symbol: "NVDA", exchange: "NASDAQ", name: "NVIDIA Corp.", providerSymbol: "NVDA", price: "180" },
      { symbol: "ZM", exchange: "NASDAQ", name: "Zoom Communications", providerSymbol: "ZM", price: "80.5" },
    ]);
    expect(seed.chains.map((c) => [c.chainId, c.rpcEnvKey])).toEqual([[84532, "BASE_SEPOLIA_RPC_URL"]]);
    expect(seed.deployments.map((d) => [d.symbol, d.chainId])).toEqual([
      ["NVDA", 84532],
      ["ZM", 84532],
    ]);
    expect(() => buildSeed([{ ticker: "AAPL", tokens: {} }], {}, oracles)).toThrow(/no starting price/);
  });
});
