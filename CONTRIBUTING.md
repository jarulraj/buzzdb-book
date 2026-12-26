# Contributing to BuzzDB Book

For a factual correction, include the chapter, section, page revision and an example that shows the problem. A few lines tracing a page ID, a counterexample or the exact BuzzDB line range are especially helpful.

## Editing a chapter

1. Use **Edit this page** in the published reader, or edit `chapters/chapterNN/chapter.md` directly. The contents page links to `configs/global_toc.json`. Keep a pull request focused on one correction.
2. Keep the opening paragraph between the title and the first section. Preserve existing listing IDs, chapter paths and section links. Changing a heading can change its anchor.
3. For a numbered listing, check the file at the commit in [buzzdb_revisions.json](chapters/buzzdb_revisions.json). Keep source numbers and tabs intact. Mark illustrative examples as such. Do not silently substitute a newer implementation.
4. Run the [build and checks](README.md#build-the-book) and look at the affected section in the reader and PDF. Include the result in your pull request. Do not commit rendered editions, environments, credentials or third-party books.

Body text should explain the general principle and identify where the implementation simplifies it. Link primary papers rather than attaching copies. Use original examples and exercises, not assessment keys or confidential course material.

## Verifying listings

The regular build is self-contained. With a separate full checkout of [BuzzDB](https://github.com/jarulraj/buzzdb), check the original lines as well:

```sh
python scripts/check_book.py --buzzdb /path/to/buzzdb
```

This reads Git objects at the pinned revisions. It does not check out another branch or run the C++ code.

## Revisions and licenses

The reader shows the last commit touching the chapter file, not the deployment commit. A modified page has no permanent link until committed. A shallow checkout or a source archive cannot provide full page history. See [Maintaining an edition](MAINTAINING.md) for release checks.

Contribute only work you have permission to share under the [text license](LICENSE) or [code license](LICENSE-CODE), as applicable. Preserve third-party notices and include sources and permissions for new artwork. See [NOTICE](NOTICE).
