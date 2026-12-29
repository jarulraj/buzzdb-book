# Building and testing BuzzDB Book

The [chapter files](chapters/) and [table of contents](configs/global_toc.json) supply the text and its order. The build uses the illustrations in the repository. It requires neither an API key nor a separate copy of BuzzDB.

## Build an offline draft

Use Python 3.12 and a full Git checkout. A shallow clone lacks the history needed to identify the last revision of each chapter. From the repository root on macOS or Linux, run:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m playwright install --only-shell chromium
python site/build.py
```

The PDF uses headless Chromium to print the reader’s local fonts, illustrations and diagrams. On Linux, add `--with-deps` to the browser installation command if system libraries are missing. After installation, PDF rendering works offline.

To preview selected chapters without overwriting the complete book or its manifest, choose separate output paths.

```sh
python scripts/export_book.py --chapters 1 --pdf output/pdf/sample.pdf \
  --tokensmith-md output/tokensmith/sample.md --manifest output/tokensmith/sample.json
```

Open `site/public/index.html` in a browser. No web server is necessary. The reader and its downloads work offline. Links to source files and papers require a connection.

| Output | File |
| --- | --- |
| Web reader | `site/public/index.html` |
| Prologue | `site/public/prologue.html` |
| Epilogue | `site/public/epilogue.html` |
| Glossary and index | `site/public/appendix.html` |
| PDF | `output/pdf/buzzdb-book.pdf` |
| TokenSmith Markdown | `output/tokensmith/buzzdb-book.tokensmith.md` |
| Manifest | `output/tokensmith/buzzdb-book.manifest.json` |

For a published copy of these files, see [Release and manifest](https://github.com/jarulraj/buzzdb-book/releases/tag/v1.0.0).

For search, use the marked Markdown. Keep the manifest with it. A chunk number identifies a passage in one version of the book and need not identify the same passage in another.

## Preview the PDF for publication

For page numbers and final review, use the PDF built by the **Book** workflow on `main`. Running Chromium separately on macOS and Linux can change line wrapping and page breaks.

With the GitHub CLI signed in and the same commit checked out, use the ID of a successful **Book** push or manual **check** run. The following commands select the latest successful push for this commit.

```sh
run_id=$(gh run list --workflow book.yml --branch main --event push --commit "$(git rev-parse HEAD)" \
  --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')
python site/build.py --preview "$run_id"
python scripts/check_book.py
```

Open `output/preview/buzzdb-book.pdf`. The command verifies the run and the download checksums, refreshes the reader and its downloads, and saves the run ID and PDF checksum in `output/preview/pages.txt`. An offline draft build leaves this review copy intact. To check a chapter's final pagination, use its bookmark in this PDF. A standalone chapter build starts its own page numbering.

The workflow retains the build for seven days. If the run is unavailable, run **Book** with **check** on `main`, then preview that run by ID. See [Maintaining an edition](MAINTAINING.md) for publication.

## Test

With the virtual environment active, run the Python tests and check the files just built:

```sh
python -m unittest discover -s tests
python scripts/check_book.py
```

The simulator tests use Node.js 24. They can run before the book is built and require no npm packages.

```sh
node --test tests/*.test.cjs
```

## Compare with C++

The simulator tests also compare results with C++ programs when the corresponding references are available. Set the appropriate environment variables before running the Node.js tests. A missing reference skips only the comparisons that require it.

| Variable | Value |
| --- | --- |
| `BUZZDB_ROOT` | A BuzzDB Git checkout containing the [revisions cited in the book](chapters/buzzdb_revisions.json) |
| `QUIZ_ORACLES` | The directory containing the C++ quiz oracles |
| `BUZZDB_BUFFER_ORACLE` | The compiled buffer comparison program |

To compare the numbered listings with the original source lines, see [Verifying listings](CONTRIBUTING.md#verifying-listings).
