.PHONY: install test lint fixture sync-pages build check

install:
	pip install -e ".[dev]"

test:
	pytest -q
	node tests/decode.test.mjs

lint:
	ruff check .

fixture:
	python make_demo.py

sync-pages:
	cp web/index.html docs/index.html
	cp web/decode.js docs/decode.js
	@echo "docs/ synced from web/"

build:
	python make_demo.py
	pytest -q
	node tests/decode.test.mjs
	ruff check .

check: sync-pages build
	@cmp web/index.html docs/index.html && echo "web==docs OK"
	@echo "All checks passed."