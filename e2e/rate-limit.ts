type CommandResult = {ok: boolean; code?: string};

export async function sendWithBackoff(send: () => Promise<CommandResult>, sequence: () => number | null,
  wait: (milliseconds: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))): Promise<CommandResult> {
  const initial = sequence();
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await send();
    if (result.ok || result.code !== 'rateLimited' || initial === null) return result;
    if (attempt === 3) throw new Error('Server rate limit remained after four attempts');
    await wait(250 * 2 ** attempt);
    if (sequence() !== initial) return {ok: false, code: 'stateChanged'};
  }
  throw new Error('Unreachable retry state');
}
