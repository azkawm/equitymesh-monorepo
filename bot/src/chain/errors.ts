import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Hex } from "viem";
import { hookAbi } from "./abis";

/**
 * Human-readable reason for a failed contract call. Unwraps the PoolManager's
 * WrappedError(target, selector, reason, details) so hook errors show up by name,
 * e.g. "SwapsPaused" or "SwapExceedsLimit" instead of "WrappedError".
 */
export function describeRevert(err: unknown): string {
  if (err instanceof BaseError) {
    const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const name = reverted.data?.errorName;
      if (name === "WrappedError") {
        const inner = reverted.data?.args?.[2] as Hex | undefined;
        if (inner && inner !== "0x") {
          try {
            return decodeErrorResult({ abi: hookAbi, data: inner }).errorName;
          } catch {
            return `WrappedError(${inner.slice(0, 10)})`;
          }
        }
      }
      if (name) return name;
      if (reverted.reason) return reverted.reason;
      return reverted.shortMessage;
    }
    return err.shortMessage;
  }
  return err instanceof Error ? err.message.split("\n")[0]! : String(err);
}
