/**
 * The shared wFJ PrivateFPC (Fee Payment Contract) used for every private-fee
 * transaction. It is a private-only contract: no deployment transaction, no
 * owner, no public functions. The only thing users share is the fee payer
 * address, which is the point: the public fee_payer stops naming the wallet.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses";
import { Fr } from "@aztec-labs/aztec.js/fields";
import { computeSecretHash } from "@aztec-labs/aztec.js/crypto";
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node";
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon";
import type { Wallet } from "@aztec-labs/aztec.js/wallet";
import {
  FPCFeePaymentMethod,
  PrivateFPCContract,
  registerPrivateContract,
} from "@alejoamiras/private-fee-juice";
import { CANONICAL_FPC_ADDRESS, NODE_URL } from "./config";

export { CANONICAL_FPC_ADDRESS };
export const CANONICAL_FPC_SALT = "0x0000000000000000000000000000000000000000000000000000000000000001";

/** Must match DOM_SEP__FPC_BRIDGE_SECRET in PrivateFPC. */
export const FPC_BRIDGE_DOMAIN = 3952304070;

/**
 * The wFJ FPC charges the whole declared maximum fee and refunds nothing.
 * This is the client-side ceiling for one transaction; it is deliberately
 * independent from whatever the RPC node reports.
 */
export const MAX_PRIVATE_FEE_PER_TX = 10_000_000_000_000_000_000n; // 10 Fee Juice (testnet currently estimates ~1.5 FJ for writes)

type FpcForWallet = {
  address: AztecAddress;
  paymentMethod: FPCFeePaymentMethod;
};

const registered = new WeakMap<object, FpcForWallet>();

/** Register the canonical FPC with this wallet's PXE, once per wallet. */
export async function privateFpcForWallet(
  wallet: Wallet,
  expectedAddress = CANONICAL_FPC_ADDRESS,
): Promise<FpcForWallet> {
  const cached = registered.get(wallet as object);
  if (cached && cached.address.equals(AztecAddress.fromStringUnsafe(expectedAddress))) {
    return cached;
  }
  const fpc = await registerPrivateContract(wallet as never, Fr.fromString(CANONICAL_FPC_SALT), {
    assertCanonical: true,
  });
  if (!fpc.address.equals(AztecAddress.fromStringUnsafe(expectedAddress))) {
    throw new Error(
      `configured private fee contract ${expectedAddress} does not match the canonical wFJ FPC ${fpc.address}`,
    );
  }
  const value = { address: fpc.address, paymentMethod: new FPCFeePaymentMethod(fpc.address) };
  registered.set(wallet as object, value);
  return value;
}

/** Derive the claimer-bound bridge secret and its L1 deposit secret hash. */
export async function deriveBridgeSecret(salt: Fr, claimer: AztecAddress): Promise<{ secret: Fr; secretHash: Fr }> {
  const secret = await poseidon2HashWithSeparator(
    [salt, claimer],
    FPC_BRIDGE_DOMAIN,
  );
  const secretHash = await computeSecretHash(secret);
  return { secret, secretHash };
}

/**
 * Estimate gas for one call paid through the canonical FPC, with a hard
 * client-side cap on the declared fee. The FPC deducts all of this, so do not
 * fall back to the node's per-transaction maximum.
 */
export async function privateFeeForCall(
  call: unknown,
  from: AztecAddress,
  paymentMethod: FPCFeePaymentMethod,
): Promise<Record<string, unknown>> {
  const [{ estimateGasSettings }, { GasFees, GasSettings }] = await Promise.all([
    import("@alejoamiras/private-fee-juice"),
    import("@aztec-labs/stdlib/gas"),
  ]);
  const node = createAztecNodeClient(NODE_URL);
  const estimated = await estimateGasSettings(call as never, {
    aztecNode: node,
    from,
    paymentMethod,
    maxAcceptableGasCost: MAX_PRIVATE_FEE_PER_TX,
  });
  // The wFJ SDK copies maxFeesPerGas into maxPriorityFeesPerGas. Almost every
  // transaction sends a zero priority tip, and a lone nonzero tip fingerprints
  // the transaction, so force the tip to zero unless the user explicitly tips.
  const gasSettings = new GasSettings(
    estimated.gasLimits,
    estimated.teardownGasLimits,
    estimated.maxFeesPerGas,
    GasFees.empty(),
  );
  return { paymentMethod, gasSettings };
}

export function isPrivateFeeAddress(value: string): boolean {
  return value.toLowerCase() === CANONICAL_FPC_ADDRESS.toLowerCase();
}


/** The user's private Fee Juice balance inside the canonical wFJ FPC. */
export async function privateFeeBalance(
  wallet: Wallet,
  owner: AztecAddress,
): Promise<bigint> {
  const fpc = PrivateFPCContract.at(AztecAddress.fromStringUnsafe(CANONICAL_FPC_ADDRESS), wallet);
  const { result } = await fpc.methods.balance_of(owner).simulate({ from: owner });
  return BigInt(result.toString());
}
