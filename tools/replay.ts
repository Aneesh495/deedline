// Verify a finished game's replay: fetch it from a running server by room
// id, or read a saved replay file, check the seed commitment, rebuild the
// game command by command, audit the ledger independently, and print the
// outcome with a short timeline.
//   node tools/replay.ts --room <id> [--server http://127.0.0.1:8787]
//   node tools/replay.ts --file replay.json

import { readFileSync } from 'node:fs';
import type { JournalEntry, JournalHeader } from '../packages/engine/src/index.ts';
import { BANK, apply, builtinBoard, checkInvariants, makeContext, newGame, ruleProfile, stateHash, verifyCommitment } from '../packages/engine/src/index.ts';
import { LedgerAuditor } from '../packages/oracle/src/index.ts';

const argv = process.argv.slice(2);
const get = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
interface Replay {
  header: JournalHeader;
  entries: JournalEntry[];
  reveal: { seed: string; salt: string };
  board: string;
  rules: string;
}
let rep: Replay;
if (get('file')) {
  const file = get('file')!;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    const why = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (e as Error).message;
    console.error(`cannot read replay file ${file}: ${why}`);
    process.exit(1);
  }
  try {
    rep = JSON.parse(text) as Replay;
  } catch (e) {
    console.error(`replay file ${file} is not valid JSON: ${(e as Error).message}`);
    process.exit(1);
  }
}
else if (get('room')) {
  const r = await fetch(`${get('server') ?? 'http://127.0.0.1:8787'}/api/replays/${get('room')}`);
  if (!r.ok) {
    console.error(`server answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    process.exit(1);
  }
  rep = (await r.json()) as Replay;
} else {
  console.error('usage: replay.ts --room <id> [--server url] | --file <replay.json>');
  process.exit(2);
}
const board = builtinBoard(rep.board);
const rules = ruleProfile(rep.rules);
const ctx = makeContext(board, rules);
const commitment = verifyCommitment(rep.header, rep.reveal.seed, rep.reveal.salt);
const s = newGame(ctx, { seats: rep.header.seats, seed: rep.reveal.seed, options: rep.header.options });
const audit = new LedgerAuditor(board, rules, rep.header.seats.length);
let hashOk = 0;
let hashBad = 0;
const name = (x: number) => (x === BANK ? 'the bank' : rep.header.seats[x]!.name);
for (const e of rep.entries) {
  const ev = apply(ctx, s, e.seat, e.a);
  audit.step(ev);
  if (e.h !== undefined) (e.h === stateHash(s) ? hashOk++ : hashBad++);
  for (const x of ev) {
    if (x.e === 'bankrupt') console.log(`turn ${s.turn}: ${name(x.seat)} went bankrupt to ${name(x.creditor)}`);
    if (x.e === 'trade') console.log(`turn ${s.turn}: ${name(x.from)} and ${name(x.to)} traded`);
    if (x.e === 'shortage') console.log(`turn ${s.turn}: building shortage`);
  }
}
const ledger = audit.compare(s);
const inv = checkInvariants(ctx, s);
console.log(`room ${rep.header.gameId}: ${rep.entries.length} commands, seed commitment ${commitment ? 'verified' : 'MISMATCH'}, ${hashOk} state hashes match, ${hashBad} differ`);
console.log(`ledger audit ${ledger.length ? 'FAILED: ' + ledger.join('; ') : 'agrees'}, invariants ${inv.length ? 'FAILED' : 'hold'}`);
console.log(`final: ${s.status}${s.winner !== null ? `, winner ${name(s.winner)}` : ''}; cash ${s.players.map((p) => `${p.name} ${p.cash}`).join(', ')}; bank holds ${s.bank.houses} houses and ${s.bank.hotels} hotels`);
process.exit(commitment && !hashBad && !ledger.length && !inv.length ? 0 : 1);
