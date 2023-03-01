# Build status

The browser game and headless arena run from a clean clone. The source includes an original rules engine, two boards, invite-only rooms, local play, bots, journals, replay, three trained models and an independent ledger auditor. Full campaign acceptance is tracked separately from the application build.

| Gate | Current evidence |
|---|---|
| G01 | Pinned edition PDF hash and model identities matched. The 2025 sheet does not enumerate the decks. The effect inventory and its provenance are documented. |
| G02–G06 | Engine tests pass for movement, jail, cards, rent, auctions, finite building stock, mortgages, trades and bankruptcy. |
| G07 | The independent oracle and ledger tests pass. The demo replay independently recomputes 486 rent charges. |
| G08 | The headless demo finishes at the last solvent seat. Frozen campaign results are pending. |
| G09 | A three-seat invite-only browser walkthrough reaches creditor bankruptcy and verifies the public replay. Server tests cover privacy, reconnect and spectators. |
| G10 | Three distinct trained model IDs match the declared weights. Agent tests cover hidden-future invariance and legal fallback. |
| G11–G12 | Full strength and ablation results are pending. The earlier 172-game diagnostic finished 154 games. |
| G13 | Desktop and phone first-session browser tests pass. |
| G14 | Three measured scripted iterations are published. Sessions with consenting human playtesters are still open. |
| G15 | Restart and reconnect diagnostics exist. Full live stress evidence is pending. |
| G16 | The verifier and controls are wired into acceptance. Full semantic verification is pending. |

The [edition inventory](rules/FEATURE_MATRIX.md) maps mechanics to source and tests. [Findings](FINDINGS.md) records the experiment outcomes and their scope.
