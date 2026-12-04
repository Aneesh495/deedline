# Deedline

Deedline is an original property-trading board game that follows the classic edition rules: buy deeds, collect rent, complete color sets, build, mortgage, trade, run auctions and push opponents into bankruptcy until one solvent player remains. It runs in the browser with private rooms and pass-and-play, and headless for bot training and evaluation.

The project is at an early stage. See [`docs/BUILD_STATUS.md`](docs/BUILD_STATUS.md) for what works today and [`docs/SCOPE.md`](docs/SCOPE.md) for the product boundaries and the rules sources.

## Requirements

- Node.js 24 or newer (the server and tools run TypeScript directly through Node's type stripping)
- npm 11
- Graphviz `dot` for rendering documentation diagrams

## Setup

```sh
make bootstrap
make build
make test
```

## License

MIT. Deedline is not affiliated with Hasbro. MONOPOLY is a trademark of Hasbro.
