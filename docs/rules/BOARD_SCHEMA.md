# Board configuration schema (`deedline.board/1`)

A board is a JSON document. The engine validates it with `indexBoard` in [`packages/engine/src/board.ts`](../../packages/engine/src/board.ts) and rejects anything that breaks a rule the engine depends on, naming the first problem. The two built-in boards are [`harbor.json`](../../packages/engine/boards/harbor.json) (classic economy, default) and [`meridian.json`](../../packages/engine/boards/meridian.json) (different economy, same topology).

You can load your own board locally. A user board is a private file on your machine; it is not uploaded or redistributed by the project, so content you do not have rights to share stays with you.

## Top level

| Field | Type | Rule |
|---|---|---|
| `schema` | `"deedline.board/1"` | required |
| `id` | string | 1-40 characters of `a-z`, `0-9`, `-` |
| `version` | string | semantic version; journals pin it together with a content hash |
| `name` | string | display name |
| `classicEconomy` | boolean | true only if every number matches the classic edition |
| `currency` | `{ symbol, name }` | display only |
| `spaces` | array | 12-64 spaces, clockwise, index 0 is the start space |
| `groups` | array of `{ id, name, color }` | 1-16 groups; each must contain 1-4 streets |
| `decks` | `{ fortune, commons }` | each 1-40 cards |

## Spaces

Every space has `kind`, a unique `key` (1-48 characters) and a `name` (1-40 characters).

| kind | Extra fields | Rules |
|---|---|---|
| `start` | none | exactly one, at index 0 |
| `jail` | none | exactly one |
| `goToJail` | none | exactly one |
| `rest` | none | any number; never pays out in the classic profile |
| `tax` | `amount` | positive integer |
| `deck` | `deck` | `fortune` or `commons` |
| `street` | `group`, `price`, `rents[6]`, `houseCost`, `mortgage`, `unmortgage` | rents for levels 0-5 must not decrease; `houseCost` positive and even (sales refund half); `0 < mortgage <= price`; `unmortgage >= mortgage` |
| `transit` | `price`, `rents[]`, `mortgage`, `unmortgage` | one rent per possible count owned |
| `utility` | `price`, `multipliers[]`, `mortgage`, `unmortgage` | one multiplier per possible count owned |

## Cards

`{ id, text, effect }`. `id` is 1-16 characters of `A-Za-z0-9_-`, unique across both decks. `text` is 1-240 characters. Effects:

| `effect.type` | Fields | Meaning |
|---|---|---|
| `advanceTo` | `target` (space key) | move forward to the target, salary if passing start, then resolve the space |
| `advanceToNearest` | `kind`: `transit` or `utility` | move forward to the nearest one; owned transit charges the card multiplier, owned utility charges 10x a fresh roll |
| `moveBack` | `steps` (1-12) | move backward, never collecting salary, then resolve the space |
| `goToJail` | none | jail without salary |
| `receive` / `pay` | `amount` | from or to the bank |
| `payEachPlayer` / `collectFromEachPlayer` | `amount` | one payment per solvent opponent, in turn order |
| `repairs` | `perHouse`, `perHotel` | pay the bank per building owned |
| `jailCard` | none | kept by the drawer until used, traded or forfeited |

## Identity

Journals record `board.id`, `board.version` and `board.hash` (64-bit fingerprint of the canonical JSON). A replay refuses to run against a board whose hash differs, so two files with the same id but different numbers can never be confused.
