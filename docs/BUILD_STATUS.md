# Build status

Deedline is a playable preview. The browser game and arena run from a fresh clone. The release candidate passed 132 tests and three live browser scenarios on desktop and phone. Its automation and packaging checks passed in [GitHub Actions](https://github.com/Aneesh495/deedline/actions/runs/47437020319).

| Gate | Evidence |
|---|---|
| G01 | Pinned edition PDF and model identities matched. The 2025 sheet does not enumerate the decks. The card-effect inventory has separate provenance. |
| G02–G06 | Engine tests cover movement, jail, cards, rent, auctions, finite building stock, mortgages, trades and bankruptcy. |
| G07 | The independent oracle and ledger tests pass. The demo replay recomputes 486 rent charges. |
| G08 | The frozen arena recorded 9,936 games with a solvent winner. Another 1,304 reached the cap. |
| G09 | The three-seat invite-only browser walkthrough placed a bid on a declined deed, negotiated a mortgaged trade, contested a building shortage, reached creditor bankruptcy, and verified its replay. Server tests cover privacy, reconnect and spectators. |
| G10 | Three distinct from-scratch training runs attempted 6,000 games each. All model IDs match. Agent tests cover hidden-future invariance and legal fallback. |
| G11 | **Incomplete.** The frozen run finished 64 games short of the declared target. The four-seat strength and frozen calibration criteria were missed. |
| G12 | Reports cover counterfactual bidding, trade and opponent-model ablations, caps, coalition observations and handicaps. The learned-only league recorded zero trades. |
| G13 | Desktop and phone first-session browser tests pass. |
| G14 | **Open.** Three measured script-driven iterations are checked in. The study has no sessions with consenting human playtesters. |
| G15 | The release candidate ran for 12.1 minutes under load. It archived 48 rooms, restored 48 after a forced restart, reconnected 286 times, and recorded zero replay, ledger or privacy failures. One room reached the cap. |
| G16 | Eleven semantic controls were rejected for the expected checks. The untouched frozen bundle's core checks passed before tampering. |

The [edition inventory](rules/FEATURE_MATRIX.md) maps mechanics to source and tests. [Findings](FINDINGS.md) records the experiment outcomes, scope, and calibration result. The full arena ran at commit `7f124fed8194602c049bc2545d6ad1d7c62a9519`. Later changes added room-bot counteroffers and a multi-card trade editor. The release candidate reproduced 86 cases across all frozen arena matchups with identical final state hashes, winners and command counts.
