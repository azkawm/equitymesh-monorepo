/** Venues the dashboard knows, with block explorers for transaction links. */
export const CHAINS: Record<number, { name: string; explorer: string }> = {
  84532: { name: "Base Sepolia", explorer: "https://sepolia.basescan.org" },
  1301: { name: "Unichain Sepolia", explorer: "https://sepolia.uniscan.xyz" },
  11155111: { name: "Sepolia", explorer: "https://sepolia.etherscan.io" },
  296: { name: "Hedera Testnet", explorer: "https://hashscan.io/testnet" },
};

export function chainName(chainId: number): string {
  return CHAINS[chainId]?.name ?? `chain ${chainId}`;
}

export function txUrl(chainId: number, txHash: string | null): string | null {
  const c = CHAINS[chainId];
  if (!c || !txHash) return null;
  return chainId === 296 ? `${c.explorer}/transaction/${txHash}` : `${c.explorer}/tx/${txHash}`;
}
