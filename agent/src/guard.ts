import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

export async function terminalPrompt(question: string) {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Use an interactive terminal to approve this action.');
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

export async function guard(
  chainId: number,
  values: Record<string, string | undefined>,
  plan: () => void,
  prompt = terminalPrompt,
) {
  const flag = chainId === 42220 ? 'PROXYPIN_ALLOW_MAINNET'
    : chainId === 11142220 ? 'PROXYPIN_ALLOW_TESTNET' : undefined;
  if (!flag) throw new Error('Unsupported chain for signing.');
  plan();
  if (values[flag] !== 'yes') throw new Error(`Set ${flag}=yes to enable signing for this chain.`);
  if (await prompt(`Type ${chainId} to approve this plan: `) !== String(chainId)) {
    throw new Error('Chain confirmation did not match.');
  }
}
