# ADR 0014: A learned afterstate value function with a heuristic prior

Status: accepted

## Context

The action space is large and variable (bid amounts, build orders, trades with cash legs), the game is stochastic with hidden deck order, and it is multiplayer. Candidate approaches: a policy network over a fixed action encoding, Monte Carlo tree search with a learned prior, or a value function over afterstates. CPU-only training on one laptop limits the budget to thousands of games, not millions.

## Decision

The learned agent (`packages/agents/src/learned/agent.ts`) scores a short candidate list by sampling one observation-consistent world, applying each candidate on a copy, and evaluating the resulting position with a value network that outputs a win distribution over viewer-relative seat slots. The tuned heuristic's own choice is always a candidate and is exempt from the management margin, so the network acts as a learned correction. Trades use the shared negotiation module with the network as evaluator, measuring both sides' gains in win probability. The network is trained from random initialization: a bootstrap stage on heuristic-league games labeled with winners, then self-play with TD(lambda) targets.

## Alternatives considered

- Policy network: would need an action encoding for trades and bids and far more games than the budget allows.
- Search with value leaves: implemented as `SearchAgent` (determinized rollouts, sequential halving, optional value leaves) and evaluated separately, at about 10x the decision cost.

## Consequences

The design is sample-efficient enough to train in about 40 minutes per run, and the agent never needs an action encoding. Its strength is bounded by the candidate generator and by the value function's accuracy, which the evaluation measures directly. The evaluation found it stronger than the tuned heuristic heads-up and weaker at four seats; see `docs/FINDINGS.md`.
