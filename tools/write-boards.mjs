// Authoring helper: writes the board JSON files from compact tables.
// The JSON files are what the engine loads; this script is kept so the
// derivation of unmortgage costs (ceil of 110 percent of the mortgage value)
// and the card wording are reviewable in one place.
import { mkdirSync, writeFileSync } from 'node:fs';

// Integer arithmetic: 1.1 * 200 is 220.00000000000003 in floating point.
const um = (m) => Math.ceil((m * 11) / 10);
const street = (key, name, group, price, rents, houseCost) => ({
  kind: 'street', key, name, group, price, rents, houseCost, mortgage: price / 2, unmortgage: um(price / 2),
});
const transit = (key, name, price, rents) => ({ kind: 'transit', key, name, price, rents, mortgage: price / 2, unmortgage: um(price / 2) });
const utility = (key, name, price, multipliers) => ({ kind: 'utility', key, name, price, multipliers, mortgage: price / 2, unmortgage: um(price / 2) });
const corner = (kind, key, name) => ({ kind, key, name });
const deck = (key, name, d) => ({ kind: 'deck', key, name, deck: d });
const tax = (key, name, amount) => ({ kind: 'tax', key, name, amount });

function fortune(t) {
  return [
    ['F01', `A gala invitation arrives by gull. Advance to ${t.top}.`, { type: 'advanceTo', target: t.topKey }],
    ['F02', 'Fair winds all the way round. Advance to Launch and collect your salary.', { type: 'advanceTo', target: 'launch' }],
    ['F03', `The foundry bell rings for you. Advance to ${t.red}. Collect your salary if you pass Launch.`, { type: 'advanceTo', target: t.redKey }],
    ['F04', `A lamplighter offers you a lift. Advance to ${t.pink}. Collect your salary if you pass Launch.`, { type: 'advanceTo', target: t.pinkKey }],
    ['F05', 'Catch the next departure. Advance to the nearest transit line. If nobody owns it you may buy it; if someone does, pay them twice the usual fare.', { type: 'advanceToNearest', kind: 'transit' }],
    ['F06', 'Your connection is leaving now. Advance to the nearest transit line. If nobody owns it you may buy it; if someone does, pay them twice the usual fare.', { type: 'advanceToNearest', kind: 'transit' }],
    ['F07', 'The grid needs a hand. Advance to the nearest utility. If nobody owns it you may buy it; if someone does, roll the dice and pay them ten times the total.', { type: 'advanceToNearest', kind: 'utility' }],
    ['F08', 'Your fishing co-op pays a dividend. Collect 50.', { type: 'receive', amount: 50 }],
    ['F09', 'A friendly constable owes you one. Keep this card to leave the Lockup for free, or trade it.', { type: 'jailCard' }],
    ['F10', 'You forgot your umbrella. Go back three spaces.', { type: 'moveBack', steps: 3 }],
    ['F11', 'Caught fishing without a license. Go directly to the Lockup. Do not pass Launch and do not collect salary.', { type: 'goToJail' }],
    ['F12', 'Storm season. Repair your buildings: pay 25 for each house and 100 for each hotel.', { type: 'repairs', perHouse: 25, perHotel: 100 }],
    ['F13', 'Your skiff blocked the slipway. Pay a 15 fine.', { type: 'pay', amount: 15 }],
    ['F14', `Take an excursion on the ${t.firstTransit}. Collect your salary if you pass Launch.`, { type: 'advanceTo', target: t.firstTransitKey }],
    ['F15', 'You are elected harbor commissioner. Pay each player 50.', { type: 'payEachPlayer', amount: 50 }],
    ['F16', 'Your boatyard loan comes due in your favor. Collect 150.', { type: 'receive', amount: 150 }],
  ].map(([id, text, effect]) => ({ id, text, effect }));
}

function commons() {
  return [
    ['C01', 'You row the regatta course and win. Advance to Launch and collect your salary.', { type: 'advanceTo', target: 'launch' }],
    ['C02', 'The harbor bank finds a ledger error in your favor. Collect 200.', { type: 'receive', amount: 200 }],
    ['C03', 'The vet patches up your harbor cat. Pay 50.', { type: 'pay', amount: 50 }],
    ['C04', 'You sell your share of the fish market stall. Collect 50.', { type: 'receive', amount: 50 }],
    ['C05', 'The neighborhood vouches for you. Keep this card to leave the Lockup for free, or trade it.', { type: 'jailCard' }],
    ['C06', 'Your fireworks scared the gulls. Go directly to the Lockup. Do not pass Launch and do not collect salary.', { type: 'goToJail' }],
    ['C07', 'Your harvest festival raffle pays out. Collect 100.', { type: 'receive', amount: 100 }],
    ['C08', 'The tax office returns an overpayment. Collect 20.', { type: 'receive', amount: 20 }],
    ['C09', 'You host the dock potluck. Collect 10 from every player.', { type: 'collectFromEachPlayer', amount: 10 }],
    ['C10', 'Your sea-wall bond matures. Collect 100.', { type: 'receive', amount: 100 }],
    ['C11', 'The clinic sends its bill. Pay 100.', { type: 'pay', amount: 100 }],
    ['C12', 'Sailing school tuition is due. Pay 50.', { type: 'pay', amount: 50 }],
    ['C13', 'You consult on a lighthouse refit. Collect 25.', { type: 'receive', amount: 25 }],
    ['C14', 'The quay needs resurfacing. Pay 40 for each house and 115 for each hotel.', { type: 'repairs', perHouse: 40, perHotel: 115 }],
    ['C15', 'Second place in the sandcastle contest. Collect 10.', { type: 'receive', amount: 10 }],
    ['C16', 'A distant aunt leaves you her rowboat fund. Collect 100.', { type: 'receive', amount: 100 }],
  ].map(([id, text, effect]) => ({ id, text, effect }));
}

const harborGroups = [
  { id: 'mudflat', name: 'Mudflat', color: '#8a6a4f' },
  { id: 'tidewater', name: 'Tidewater', color: '#5fb8c9' },
  { id: 'lantern', name: 'Lantern', color: '#d4669a' },
  { id: 'market', name: 'Market', color: '#e8913a' },
  { id: 'foundry', name: 'Foundry', color: '#c8413b' },
  { id: 'orchard', name: 'Orchard', color: '#e3c23c' },
  { id: 'garden', name: 'Garden', color: '#3f9e5d' },
  { id: 'summit', name: 'Summit', color: '#3a4fa3' },
];

const harborSpaces = [
  corner('start', 'launch', 'Launch'),
  street('kelp-row', 'Kelp Row', 'mudflat', 60, [2, 10, 30, 90, 160, 250], 50),
  deck('commons-1', 'Commons', 'commons'),
  street('gull-lane', 'Gull Lane', 'mudflat', 60, [4, 20, 60, 180, 320, 450], 50),
  tax('dock-levy', 'Dock Levy', 200),
  transit('north-ferry', 'North Ferry', 200, [25, 50, 100, 200]),
  street('ferry-steps', 'Ferry Steps', 'tidewater', 100, [6, 30, 90, 270, 400, 550], 50),
  deck('fortune-1', 'Fortune', 'fortune'),
  street('netmaker-street', 'Netmaker Street', 'tidewater', 100, [6, 30, 90, 270, 400, 550], 50),
  street('pier-walk', 'Pier Walk', 'tidewater', 120, [8, 40, 100, 300, 450, 600], 50),
  corner('jail', 'lockup', 'Lockup'),
  street('lamplight-way', 'Lamplight Way', 'lantern', 140, [10, 50, 150, 450, 625, 750], 100),
  utility('tidal-power', 'Tidal Power', 150, [4, 10]),
  street('chandler-court', 'Chandler Court', 'lantern', 140, [10, 50, 150, 450, 625, 750], 100),
  street('rope-street', 'Rope Street', 'lantern', 160, [12, 60, 180, 500, 700, 900], 100),
  transit('canal-tram', 'Canal Tram', 200, [25, 50, 100, 200]),
  street('spice-yard', 'Spice Yard', 'market', 180, [14, 70, 200, 550, 750, 950], 100),
  deck('commons-2', 'Commons', 'commons'),
  street('weavers-row', 'Weavers Row', 'market', 180, [14, 70, 200, 550, 750, 950], 100),
  street('grain-exchange', 'Grain Exchange', 'market', 200, [16, 80, 220, 600, 800, 1000], 100),
  corner('rest', 'plaza', 'Plaza'),
  street('anvil-street', 'Anvil Street', 'foundry', 220, [18, 90, 250, 700, 875, 1050], 150),
  deck('fortune-2', 'Fortune', 'fortune'),
  street('bellows-lane', 'Bellows Lane', 'foundry', 220, [18, 90, 250, 700, 875, 1050], 150),
  street('forge-square', 'Forge Square', 'foundry', 240, [20, 100, 300, 750, 925, 1100], 150),
  transit('harbor-rail', 'Harbor Rail', 200, [25, 50, 100, 200]),
  street('cider-hill', 'Cider Hill', 'orchard', 260, [22, 110, 330, 800, 975, 1150], 150),
  street('pear-terrace', 'Pear Terrace', 'orchard', 260, [22, 110, 330, 800, 975, 1150], 150),
  utility('reservoir', 'Reservoir', 150, [4, 10]),
  street('blossom-rise', 'Blossom Rise', 'orchard', 280, [24, 120, 360, 850, 1025, 1200], 150),
  corner('goToJail', 'to-lockup', 'Go to Lockup'),
  street('fern-avenue', 'Fern Avenue', 'garden', 300, [26, 130, 390, 900, 1100, 1275], 200),
  street('willow-crescent', 'Willow Crescent', 'garden', 300, [26, 130, 390, 900, 1100, 1275], 200),
  deck('commons-3', 'Commons', 'commons'),
  street('glasshouse-park', 'Glasshouse Park', 'garden', 320, [28, 150, 450, 1000, 1200, 1400], 200),
  transit('skyline-cable', 'Skyline Cable', 200, [25, 50, 100, 200]),
  deck('fortune-3', 'Fortune', 'fortune'),
  street('lookout-heights', 'Lookout Heights', 'summit', 350, [35, 175, 500, 1100, 1300, 1500], 200),
  tax('yacht-duty', 'Yacht Duty', 100),
  street('crown-promenade', 'Crown Promenade', 'summit', 400, [50, 200, 600, 1400, 1700, 2000], 200),
];

const harbor = {
  schema: 'deedline.board/1',
  id: 'harbor',
  version: '1.0.0',
  name: 'Deedline Harbor',
  classicEconomy: true,
  currency: { symbol: 'Đ', name: 'deeds' },
  spaces: harborSpaces,
  groups: harborGroups,
  decks: {
    fortune: { id: 'fortune', name: 'Fortune', cards: fortune({ top: 'Crown Promenade', topKey: 'crown-promenade', red: 'Forge Square', redKey: 'forge-square', pink: 'Lamplight Way', pinkKey: 'lamplight-way', firstTransit: 'North Ferry', firstTransitKey: 'north-ferry' }) },
    commons: { id: 'commons', name: 'Commons', cards: commons() },
  },
};

// Meridian: same topology, a different economy. Cheap groups cost more and
// earn more, expensive groups are cheaper to develop, taxes are lower and the
// transit ladder is flatter. It exists to test whether bots generalize beyond
// the classic price ladder. It is labeled classicEconomy=false.
const meridianGroups = [
  { id: 'clay', name: 'Clay', color: '#9c5b3c' },
  { id: 'reed', name: 'Reed', color: '#6fa8a0' },
  { id: 'heather', name: 'Heather', color: '#a46bb5' },
  { id: 'saffron', name: 'Saffron', color: '#e0a030' },
  { id: 'ember', name: 'Ember', color: '#d8553f' },
  { id: 'wheat', name: 'Wheat', color: '#d9c45a' },
  { id: 'pine', name: 'Pine', color: '#2f7d55' },
  { id: 'slate', name: 'Slate', color: '#47577d' },
];

const meridianSpaces = [
  corner('start', 'launch', 'Launch'),
  street('clay-path', 'Clay Path', 'clay', 80, [4, 20, 60, 180, 300, 420], 60),
  deck('commons-1', 'Commons', 'commons'),
  street('kiln-road', 'Kiln Road', 'clay', 80, [6, 30, 90, 240, 380, 520], 60),
  tax('toll-gate', 'Toll Gate', 150),
  transit('valley-coach', 'Valley Coach', 200, [30, 60, 110, 180]),
  street('reed-bank', 'Reed Bank', 'reed', 110, [8, 40, 110, 320, 460, 600], 60),
  deck('fortune-1', 'Fortune', 'fortune'),
  street('heron-walk', 'Heron Walk', 'reed', 110, [8, 40, 110, 320, 460, 600], 60),
  street('millpond-row', 'Millpond Row', 'reed', 130, [10, 50, 130, 360, 500, 650], 60),
  corner('jail', 'lockup', 'Lockup'),
  street('heather-close', 'Heather Close', 'heather', 150, [12, 60, 170, 480, 650, 780], 100),
  utility('windmill', 'Windmill', 150, [4, 10]),
  street('bramble-lane', 'Bramble Lane', 'heather', 150, [12, 60, 170, 480, 650, 780], 100),
  street('thistle-court', 'Thistle Court', 'heather', 170, [14, 70, 200, 520, 720, 900], 100),
  transit('river-barge', 'River Barge', 200, [30, 60, 110, 180]),
  street('saffron-yard', 'Saffron Yard', 'saffron', 170, [14, 70, 200, 540, 740, 920], 100),
  deck('commons-2', 'Commons', 'commons'),
  street('mustard-mews', 'Mustard Mews', 'saffron', 170, [14, 70, 200, 540, 740, 920], 100),
  street('cumin-square', 'Cumin Square', 'saffron', 190, [16, 80, 220, 580, 780, 960], 100),
  corner('rest', 'green', 'Village Green'),
  street('ember-street', 'Ember Street', 'ember', 230, [18, 90, 260, 700, 860, 1020], 130),
  deck('fortune-2', 'Fortune', 'fortune'),
  street('cinder-way', 'Cinder Way', 'ember', 230, [18, 90, 260, 700, 860, 1020], 130),
  street('beacon-hill', 'Beacon Hill', 'ember', 250, [20, 100, 300, 740, 900, 1060], 130),
  transit('hill-railway', 'Hill Railway', 200, [30, 60, 110, 180]),
  street('wheatfield-road', 'Wheatfield Road', 'wheat', 240, [20, 100, 300, 760, 920, 1080], 130),
  street('barley-rise', 'Barley Rise', 'wheat', 240, [20, 100, 300, 760, 920, 1080], 130),
  utility('aqueduct', 'Aqueduct', 150, [4, 10]),
  street('granary-lane', 'Granary Lane', 'wheat', 260, [22, 110, 330, 800, 960, 1120], 130),
  corner('goToJail', 'to-lockup', 'Go to Lockup'),
  street('pinewood-drive', 'Pinewood Drive', 'pine', 280, [24, 120, 360, 850, 1020, 1180], 160),
  street('cedar-walk', 'Cedar Walk', 'pine', 280, [24, 120, 360, 850, 1020, 1180], 160),
  deck('commons-3', 'Commons', 'commons'),
  street('larch-park', 'Larch Park', 'pine', 300, [26, 130, 400, 920, 1100, 1260], 160),
  transit('ridge-funicular', 'Ridge Funicular', 200, [30, 60, 110, 180]),
  deck('fortune-3', 'Fortune', 'fortune'),
  street('slate-terrace', 'Slate Terrace', 'slate', 330, [32, 160, 460, 1000, 1200, 1400], 160),
  tax('estate-duty', 'Estate Duty', 75),
  street('summit-hall', 'Summit Hall', 'slate', 360, [42, 180, 520, 1200, 1450, 1700], 160),
];

const meridian = {
  schema: 'deedline.board/1',
  id: 'meridian',
  version: '1.0.0',
  name: 'Meridian Valley',
  classicEconomy: false,
  currency: { symbol: 'Đ', name: 'deeds' },
  spaces: meridianSpaces,
  groups: meridianGroups,
  decks: {
    fortune: { id: 'fortune', name: 'Fortune', cards: fortune({ top: 'Summit Hall', topKey: 'summit-hall', red: 'Beacon Hill', redKey: 'beacon-hill', pink: 'Heather Close', pinkKey: 'heather-close', firstTransit: 'Valley Coach', firstTransitKey: 'valley-coach' }) },
    commons: { id: 'commons', name: 'Commons', cards: commons() },
  },
};

const dir = new URL('../packages/engine/boards/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('harbor.json', dir), JSON.stringify(harbor, null, 1) + '\n');
writeFileSync(new URL('meridian.json', dir), JSON.stringify(meridian, null, 1) + '\n');
console.log('wrote', harbor.spaces.length, meridian.spaces.length);
