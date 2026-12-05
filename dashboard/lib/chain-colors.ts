/** One color per chain, everywhere (validated against the panel surface for the price chart). */
export const CHAIN_COLOR: Record<number, string> = { 84532: "#548cff", 1301: "#d95926", 11155111: "#199e70", 296: "#c24fa8" };
export const CHAIN_FALLBACK = "#9085e9";
export const chainColor = (chainId: number) => CHAIN_COLOR[chainId] ?? CHAIN_FALLBACK;

/** Short chain label for tight spaces: "Base Sepolia" -> "Base", "Sepolia" stays. */
export const shortChain = (name: string) => (name === "Sepolia" ? "Sepolia" : name.replace(/ (Sepolia|Testnet)$/, ""));
