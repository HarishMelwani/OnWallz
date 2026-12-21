/**
 * L1 -> wFJ PrivateFPC bridge.
 *
 * The user deposits Fee Juice to the canonical FPC on L1 with a secret bound
 * to their Aztec address. On L2 the claim is minted into their private FPC
 * balance, which can then pay fees for any app using the same canonical FPC.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses";
import { Fr } from "@aztec-labs/aztec.js/fields";
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node";
import { waitForL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging";
import { NODE_URL } from "./config";
import { CANONICAL_FPC_ADDRESS, deriveBridgeSecret } from "./privateFee";

type Eip1193Provider = {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
};

type PrivateFeeNetwork = {
  chainId: number;
  feeJuice: string;
  portal: string;
  feeAssetHandler?: string;
};

export type PrivateFeeClaim = {
  amount: string;
  salt: string;
  leafIndex: string;
  messageHash: string;
  txHash: string;
};

type PendingDeposit = {
  amount: string;
  salt: string;
  leafIndex?: string;
  messageHash?: string;
  txHash?: string;
  createdAt: number;
};

export type FundPrivateFeeResult = PrivateFeeClaim;

export type FundPrivateFeeParams = {
  claimer: string;
  amount?: bigint;
  onStatus?: (message: string) => void;
  onTxHash?: (txHash: string) => void;
};

const PENDING_PREFIX = "onwallz.privateFee.pending.";

function l1Provider(): Eip1193Provider {
  const provider = (window as unknown as { ethereum?: Eip1193Provider }).ethereum;
  if (!provider) {
    throw new Error("no L1 wallet found in this browser. Install MetaMask or another Ethereum wallet to add private Fee Juice.");
  }
  return provider;
}

function feeAmountText(value: bigint): string {
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n).toString().padStart(18, "0").slice(0, 4).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

async function readNetwork(): Promise<PrivateFeeNetwork> {
  const node = createAztecNodeClient(NODE_URL);
  const info = await node.getNodeInfo();
  const addresses = info.l1ContractAddresses as unknown as Record<string, { toString(): string }>;
  const read = (name: string): string => {
    const value = addresses[name];
    if (!value) throw new Error(`node did not report ${name}`);
    return value.toString();
  };
  const handler = addresses.feeAssetHandlerAddress?.toString();
  return {
    chainId: Number(info.l1ChainId),
    feeJuice: read("feeJuiceAddress"),
    portal: read("feeJuicePortalAddress"),
    feeAssetHandler: handler && !/^0x0+$/.test(handler) ? handler : undefined,
  };
}

export async function privateFeeNetwork(): Promise<{
  chainId: number;
  hasFaucet: boolean;
  chainName: string;
}> {
  const network = await readNetwork();
  return {
    chainId: network.chainId,
    hasFaucet: Boolean(network.feeAssetHandler),
    chainName:
      network.chainId === 1
        ? "Ethereum"
        : network.chainId === 11155111
          ? "Sepolia"
          : `L1 chain ${network.chainId}`,
  };
}

async function connectL1(chainId: number): Promise<{
  address: `0x${string}`;
  client: unknown;
}> {
  const provider = l1Provider();
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as unknown;
  if (!Array.isArray(accounts) || typeof accounts[0] !== "string") {
    throw new Error("your L1 wallet returned no account");
  }
  const address = accounts[0] as `0x${string}`;

  let activeChain = Number(String(await provider.request({ method: "eth_chainId" })));
  if (activeChain !== chainId) {
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: `0x${chainId.toString(16)}` }],
      });
      activeChain = Number(String(await provider.request({ method: "eth_chainId" })));
    } catch {
      throw new Error(`switch your L1 wallet to ${chainId === 11155111 ? "Sepolia" : `chain ${chainId}`} and try again`);
    }
  }
  if (activeChain !== chainId) {
    throw new Error(`switch your L1 wallet to ${chainId === 11155111 ? "Sepolia" : `chain ${chainId}`} and try again`);
  }

  const [{ createWalletClient, custom, publicActions }, { mainnet, sepolia }] = await Promise.all([
    import("viem"),
    import("viem/chains"),
  ]);
  const chain = chainId === 1 ? mainnet : chainId === 11155111 ? sepolia : null;
  if (!chain) throw new Error(`unsupported L1 chain ${chainId}`);
  const client = createWalletClient({
    account: address,
    chain,
    transport: custom(provider as never),
  }).extend(publicActions);
  return { address, client };
}

/** Ask the browser's L1 wallet to connect and verify it is on the fee network. */
export async function connectPrivateFeeL1(): Promise<{
  address: string;
  chainId: number;
  chainName: string;
  hasFaucet: boolean;
}> {
  const network = await readNetwork();
  const l1 = await connectL1(network.chainId);
  return {
    address: l1.address,
    chainId: network.chainId,
    chainName:
      network.chainId === 1
        ? "Ethereum"
        : network.chainId === 11155111
          ? "Sepolia"
          : `L1 chain ${network.chainId}`,
    hasFaucet: Boolean(network.feeAssetHandler),
  };
}

function pendingKey(claimer: string): string {
  return `${PENDING_PREFIX}${CANONICAL_FPC_ADDRESS.toLowerCase()}.${claimer.toLowerCase()}`;
}

function savePending(claimer: string, value: PendingDeposit): void {
  try {
    localStorage.setItem(pendingKey(claimer), JSON.stringify(value));
  } catch {
    // Private storage can be unavailable in a locked-down browser; the live
    // modal still shows the claim in memory.
  }
}

export function loadPendingPrivateFee(claimer: string): (PrivateFeeClaim & { status?: "depositing" }) | null {
  try {
    const raw = localStorage.getItem(pendingKey(claimer));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingDeposit>;
    if (!parsed.amount || !parsed.salt || !parsed.leafIndex || !parsed.messageHash || !parsed.txHash) {
      return {
        amount: parsed.amount ?? "0",
        salt: parsed.salt ?? "0",
        leafIndex: "0",
        messageHash: "0",
        txHash: parsed.txHash ?? "",
        status: "depositing",
      };
    }
    return {
      amount: parsed.amount,
      salt: parsed.salt,
      leafIndex: parsed.leafIndex,
      messageHash: parsed.messageHash,
      txHash: parsed.txHash,
    };
  } catch {
    return null;
  }
}

export function clearPendingPrivateFee(claimer: string): void {
  try {
    localStorage.removeItem(pendingKey(claimer));
  } catch {
    // ignore unavailable storage
  }
}

/**
 * Deposit Fee Juice on L1 to the canonical FPC with a secret bound to the
 * claimer's Aztec address. Returns after the L1 deposit is mined; the L1->L2
 * message may still need to become ready before claiming.
 */
export async function fundPrivateFee(params: FundPrivateFeeParams): Promise<FundPrivateFeeResult> {
  const { claimer, onStatus = () => {} } = params;
  const network = await readNetwork();
  const l1 = await connectL1(network.chainId);
  onStatus(`L1 wallet ${l1.address.slice(0, 6)}…${l1.address.slice(-4)} connected`);

  const [
    { FeeJuicePortalAbi },
    { FeeAssetHandlerAbi },
    { TestERC20Abi },
    { getContract, parseEventLogs },
  ] = await Promise.all([
    import("@aztec-foundation/l1-artifacts/FeeJuicePortalAbi"),
    import("@aztec-foundation/l1-artifacts/FeeAssetHandlerAbi"),
    import("@aztec-foundation/l1-artifacts/TestERC20Abi"),
    import("viem"),
  ]);

  type HandlerContract = {
    read: { mintAmount(): Promise<bigint> };
    write: { mint(args: readonly [`0x${string}`]): Promise<`0x${string}`> };
  };
  type TokenContract = {
    read: { balanceOf(args: readonly [`0x${string}`]): Promise<bigint> };
    write: { approve(args: readonly [`0x${string}`, bigint]): Promise<`0x${string}`> };
  };
  const waitReceipt = (hash: `0x${string}`) =>
    (l1.client as {
      waitForTransactionReceipt(args: { hash: `0x${string}` }): Promise<{ logs: unknown[] }>;
    }).waitForTransactionReceipt({ hash });

  const handler = network.feeAssetHandler
    ? (getContract({
        address: network.feeAssetHandler as `0x${string}`,
        abi: FeeAssetHandlerAbi,
        client: l1.client as never,
      }) as unknown as HandlerContract)
    : null;
  const token = getContract({
    address: network.feeJuice as `0x${string}`,
    abi: TestERC20Abi,
    client: l1.client as never,
  }) as unknown as TokenContract;

  const mintAmount = handler ? await handler.read.mintAmount() : undefined;
  let amount = params.amount;
  if (amount === undefined) {
    if (mintAmount === undefined) throw new Error("choose how much private Fee Juice to add");
    amount = mintAmount;
  }
  if (amount <= 0n) throw new Error("amount must be greater than zero");
  if (mintAmount !== undefined && amount !== mintAmount) {
    throw new Error(
      `this testnet faucet mints exactly ${feeAmountText(mintAmount)} Fee Juice per deposit; use that amount`,
    );
  }
  onStatus(`using ${feeAmountText(amount)} Fee Juice`);

  let balance = await token.read.balanceOf([l1.address]);
  if (balance < amount) {
    if (handler && mintAmount !== undefined && amount === mintAmount) {
      onStatus("minting test Fee Juice from the L1 faucet…");
      // Use the browser wallet's eth_sendTransaction path directly. The Aztec
      // L1 helper signs raw txs via eth_signTransaction, which extensions do not
      // expose; these calls go through normal wallet transactions instead.
      await waitReceipt(await handler.write.mint([l1.address]));
      balance = await token.read.balanceOf([l1.address]);
    }
    if (balance < amount) {
      throw new Error(
        `not enough Fee Juice on L1: need ${feeAmountText(amount)}, have ${feeAmountText(balance)}`,
      );
    }
  }

  onStatus("approving the Fee Juice portal…");
  await waitReceipt(
    await token.write.approve([network.portal as `0x${string}`, amount]),
  );

  const salt = Fr.random();
  const claimerAddress = AztecAddress.fromStringUnsafe(claimer);
  const { secretHash } = await deriveBridgeSecret(salt, claimerAddress);
  savePending(claimer, {
    amount: amount.toString(),
    salt: salt.toString(),
    createdAt: Date.now(),
  });

  onStatus("confirm the deposit in your L1 wallet…");
  const portal = getContract({
    address: network.portal as `0x${string}`,
    abi: FeeJuicePortalAbi,
    client: l1.client as never,
  }) as unknown as {
    write: {
      depositToAztecPublic(args: readonly [`0x${string}`, bigint, `0x${string}`]): Promise<`0x${string}`>;
    };
  };
  let txHash: `0x${string}`;
  try {
    txHash = await portal.write.depositToAztecPublic([
      CANONICAL_FPC_ADDRESS as `0x${string}`,
      amount,
      secretHash.toString() as `0x${string}`,
    ]);
  } catch (err) {
    clearPendingPrivateFee(claimer);
    throw err;
  }
  params.onTxHash?.(txHash);
  savePending(claimer, {
    amount: amount.toString(),
    salt: salt.toString(),
    txHash,
    createdAt: Date.now(),
  });
  onStatus("waiting for the L1 deposit to be mined…");
  const receipt = await (l1.client as {
    waitForTransactionReceipt(args: { hash: `0x${string}` }): Promise<{ logs: unknown[] }>;
  }).waitForTransactionReceipt({ hash: txHash });

  const events = parseEventLogs({
    abi: FeeJuicePortalAbi,
    eventName: "DepositToAztecPublic",
    logs: receipt.logs as never,
  }) as unknown as Array<{
    args: { key: string; index: bigint; amount: bigint; to: string; secretHash: string };
  }>;
  const event = events.find((e) => {
    const args = e.args;
    return (
      normalizeHex(args.to) === normalizeHex(CANONICAL_FPC_ADDRESS) &&
      args.amount === amount &&
      normalizeHex(args.secretHash) === normalizeHex(secretHash.toString())
    );
  });
  if (!event) throw new Error("the L1 deposit succeeded but its DepositToAztecPublic event was not found");
  const messageHash = Fr.fromString(event.args.key);
  const leafIndex = new Fr(event.args.index);
  savePending(claimer, {
    amount: amount.toString(),
    salt: salt.toString(),
    leafIndex: leafIndex.toString(),
    messageHash: messageHash.toString(),
    txHash,
    createdAt: Date.now(),
  });
  onStatus("L1 deposit mined; waiting for the L1→L2 message…");
  return {
    amount: amount.toString(),
    salt: salt.toString(),
    leafIndex: leafIndex.toString(),
    messageHash: messageHash.toString(),
    txHash,
  };
}

function normalizeHex(value: unknown): string {
  const s = String(value).toLowerCase();
  return s.startsWith("0x") ? s : `0x${s}`;
}

/** Wait until the L2 node has inserted the L1->L2 message. */
export async function waitForPrivateFeeMessage(messageHash: string): Promise<void> {
  const node = createAztecNodeClient(NODE_URL);
  await waitForL1ToL2MessageReady(node, Fr.fromString(messageHash), { timeoutSeconds: 600 });
}
