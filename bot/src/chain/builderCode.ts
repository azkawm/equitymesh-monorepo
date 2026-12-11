import { concat, stringToHex, toHex, type Hex } from "viem";

/**
 * Base Builder Code (ERC-8021): a suffix appended to a transaction's calldata. Contracts ignore it; Base's
 * indexers read it to credit the transaction to the project that owns the code (https://dashboard.base.org).
 * Layout: the code in ASCII, its length (1 byte), schema id 0 (1 byte), then the 16-byte ERC-8021 marker.
 */
const ERC8021_MARKER: Hex = "0x80218021802180218021802180218021";

/** Chains where the suffix is attached: Base mainnet and Base Sepolia. */
export const BUILDER_CODE_CHAIN_IDS: ReadonlySet<number> = new Set([8453, 84532]);

export function builderCodeSuffix(code: string): Hex {
  const bytes = stringToHex(code);
  const length = (bytes.length - 2) / 2;
  if (length === 0 || length > 255) throw new Error(`builder code must be 1-255 bytes, got ${length}`);
  return concat([bytes, toHex(length, { size: 1 }), "0x00", ERC8021_MARKER]);
}
