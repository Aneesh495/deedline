# Deedline build entry points. Targets that are not implemented yet fail with
# exit status 2 so that automation never mistakes a placeholder for success.

NODE ?= node
NPM ?= npm

.PHONY: bootstrap doctor build test data demo bench stress docs acceptance verify release \
        rules room simulate train arena replay playtest

define pending
	@echo "make $(1): not implemented yet (see docs/BUILD_STATUS.md)" >&2; exit 2
endef

bootstrap:
	$(NPM) ci

doctor:
	$(call pending,doctor)

build:
	$(NPM) run typecheck

test:
	$(NPM) test

data:
	$(call pending,data)

demo:
	$(call pending,demo)

bench:
	$(call pending,bench)

stress:
	$(call pending,stress)

docs:
	$(call pending,docs)

acceptance:
	$(call pending,acceptance)

verify:
	$(call pending,verify)

release:
	$(call pending,release)

rules:
	$(call pending,rules)

room:
	$(call pending,room)

simulate:
	$(call pending,simulate)

train:
	$(call pending,train)

arena:
	$(call pending,arena)

replay:
	$(call pending,replay)

playtest:
	$(call pending,playtest)
