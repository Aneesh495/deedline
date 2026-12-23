# Deedline build entry points. Each target runs real work; see README.md.
# Long campaigns take RUN_ID and PROFILE (full or diag) explicitly.

NODE ?= node
NPM ?= npm
PROFILE ?= diag
RUN_ID ?=
EVIDENCE ?=
PORT ?= 8787

export PLAYWRIGHT_SKIP_BROWSER_GC := 1

.PHONY: bootstrap doctor build test data demo bench stress docs acceptance verify release \
        rules room simulate train arena replay playtest

bootstrap:
	$(NPM) ci
	npx playwright install chromium-headless-shell

doctor:
	$(NODE) tools/doctor.ts

build:
	npx tsc -p tsconfig.json --noEmit
	cd packages/client && npx vite build

test:
	$(NODE) --test tools/driver-retry.test.ts
	npx vitest run

data:
	tools/fetch-sources.sh
	$(NODE) tools/check-models.ts

demo:
	$(NODE) tools/demo.ts

bench:
	$(NODE) tools/bench.ts --out runs/bench.json

stress: build
	$(NODE) tools/stress.ts --minutes 2 --rooms 4 --out runs/stress.json

docs:
	$(NODE) tools/docs.ts

acceptance:
	@test -n "$(RUN_ID)" || (echo "set RUN_ID=<new id>" >&2; exit 2)
	$(MAKE) build
	$(NODE) tools/acceptance.ts --run-id $(RUN_ID) --profile $(PROFILE)

verify:
	@test -n "$(EVIDENCE)" || (echo "set EVIDENCE=<evidence directory>" >&2; exit 2)
	$(NODE) packages/verifier/src/cli.ts --evidence "$(EVIDENCE)" --source .

release: build
	tools/release.sh

rules:
	npx vitest run packages/engine packages/oracle

room: build
	PORT=$(PORT) $(NODE) packages/server/src/main.ts

simulate:
	$(NODE) packages/arena/src/cli.ts simulate --games 200 --lineup heuristic,heuristic,random,random

train:
	tools/train-all.sh $(if $(filter full,$(PROFILE)),full,diag)

arena:
	@test -n "$(RUN_ID)" || (echo "set RUN_ID=<new id>" >&2; exit 2)
	$(NODE) packages/arena/src/cli.ts campaign --plan plans/eval-v1.json --out runs/arena-$(RUN_ID) $(if $(CLUSTERS),--cluster-limit $(CLUSTERS),)
	$(NODE) packages/arena/src/cli.ts summarize --plan plans/eval-v1.json --dir runs/arena-$(RUN_ID) --run-id $(RUN_ID)

replay:
	$(NODE) tools/replay.ts $(if $(ROOM),--room $(ROOM),) $(if $(FILE),--file $(FILE),)

playtest: build
	npx playwright test e2e/usability.spec.ts
