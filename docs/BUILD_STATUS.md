# Build status

Deedline is a playable preview. The patch release fixes lobby start order, restart recovery, browser replay validation, and loading the experimental model. The [continuous integration workflow](../.github/workflows/ci.yml) runs unit and integration tests, a live browser game, a room restart and the verifier's negative controls.

| Gate | Evidence |
|---|---|
| G01 | Pinned edition PDF and model identities matched. The 2025 sheet does not enumerate the decks. The card-effect inventory has separate provenance. |
| G02–G06 | Engine tests cover movement, jail, cards, rent, auctions, finite building stock, mortgages, trades and bankruptcy. |
| G07 | The independent oracle and ledger tests pass. The demo replay recomputes 486 rent charges. |
| G08 | The frozen arena recorded 9,936 games with a solvent winner. Another 1,304 reached the cap. |
| G09 | The three-seat invite-only browser walkthrough placed a bid on a declined deed, negotiated a mortgaged trade, contested a building shortage, reached creditor bankruptcy, and verified its replay. Server tests cover privacy, reconnect, spectators, guest-first lobby connections, torn journal tails and a crash on the last move. |
| G10 | Three distinct from-scratch training runs attempted 6,000 games each. All model IDs match. Agent tests cover hidden-future invariance and legal fallback. |
| G11 | **Incomplete for strength.** A source-bound audit verified 12,776 completed games across three declared plans. The frozen run remains 64 games short. Fresh rotation calibration passed, and the late-game learned policy still missed the 28% improvement target. |
| G12 | Reports cover counterfactual bidding, trade and opponent-model ablations, caps, coalition observations and handicaps. The learned-only league recorded zero trades. |
| G13 | Desktop and phone first-session browser tests pass. |
| G14 | **Open.** Three measured script-driven iterations are checked in. The [facilitator protocol](ux/PLAYTEST.md) is ready. The study has no sessions with consenting human playtesters. |
| G15 | The release candidate ran for 12.1 minutes under load. It archived 48 rooms, restored 48 after a forced restart, reconnected 286 times, and recorded zero replay, ledger or privacy failures. One room reached the cap. The [follow-up mixed-room run](results/patch-live-stress.json) archived 37 of 37 games and completed a forced restart in its two-minute profile. |
| G16 | Eleven semantic controls were rejected for the expected checks. The untouched frozen bundle's core checks passed before tampering. |

The [edition inventory](rules/FEATURE_MATRIX.md) maps mechanics to source and tests. [Findings](FINDINGS.md) records the experiment outcomes, scope, and calibration result. The full arena ran at commit `7f124fed8194602c049bc2545d6ad1d7c62a9519`. Later changes added room-bot counteroffers and a multi-card trade editor. The release candidate reproduced 86 cases across all frozen arena matchups with identical final state hashes, winners and command counts.
