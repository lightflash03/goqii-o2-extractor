# Contributing to goqii-o2-extractor

Thanks for helping out. The project is small and opinionated about two things:
**correct decode logic** and **Python/JS parity**. Please keep both intact.

## Getting started

```bash
pip install -e ".[dev]"      # Python + dev extras (pytest, ruff)
make test                     # run everything locally
```

## Project layout & the golden rule

```
goqii/protocol.py   Python decoders          ─┐  these two implement the SAME
web/decode.js       JS decoders              ─┘  logic and MUST stay in sync
tests/decode.test.mjs  parity test: feeds the same capture through both and
                       fails on any divergence
```

**Golden rule:** if you change a decoder, update BOTH `goqii/protocol.py` and
`web/decode.js`, regenerate/extend the fixture, and run `make test`. The parity
test will flag you if you forget — that's by design.

## Adding / changing a decoder

1. Preview decode logic against the protocol in `PROTOCOL.md`.
2. Implement it in `goqii/protocol.py` **and** `web/decode.js`.
3. Extend `make_demo.py` with a deterministic fixture case and assert exact
   values in `tests/test_sample_capture.py`.
4. Add matching assertions to `tests/decode.test.mjs`.
5. `make build` and confirm clean.

## Sync the web deploy

The GitHub Pages app is served from `docs/`, which is a deploy copy of `web/`.
Keep them identical:

```bash
make sync-pages      # copies web/ -> docs/
```

CI also asserts `web/index.html == docs/index.html`, so the parity gate is
automatic.

## Code style

- Python: ruff (see `pyproject.toml`), import-sorted, typed signatures.
- JS: no build step, single dependency-free file, UMD export.

## Testing

```bash
make lint      # ruff check .
make test      # pytest + node tests/decode.test.mjs
```

## Opening a PR

- Branch, make a focused change with tests, run `make build`.
- Describe what decode behavior changed and why.
- If it touches the web app, confirm the live Pages deploy still works.