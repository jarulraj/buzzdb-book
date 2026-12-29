# Maintaining an edition

Set `version` and `version_date` (YYYY-MM-DD) in [global_toc.json](configs/global_toc.json) for each new book version. Keep the README, suggested credit in LICENSE and CITATION.cff in agreement. Rebuilding the same version does not change its date.

Run the [local checks](BUILDING.md) in a fresh, full clone. For a release, also run [the listing comparison](CONTRIBUTING.md#verifying-listings). Confirm the author and affiliation, permissions for the text, examples, exercises and artwork (including the BuzzDB logo), citation, license notices and external reading links. Check both reader widths, a chapter's history and the PDF contents links.

The [Book workflow](.github/workflows/book.yml) checks pull requests, pushes to main and version tags without publishing. A push or manual **check** on `main` also saves a GitHub Pages artifact for seven days. [Preview that build locally](BUILDING.md#preview-the-pdf-for-publication) before publication.

## After publication is authorized

1. Verify the public repository name agrees with `repository` in [global_toc.json](configs/global_toc.json) and the workflow gate. The intended repository is `jarulraj/buzzdb-book` on `main`. Enable Issues and pull requests for corrections.
2. Set Pages to GitHub Actions, protect the production environment and main branch, and restrict who can create version tags. The manual publication jobs require the repository to be public and the Actions variable `BUZZDB_BOOK_PUBLISH` to equal `true`. Leave it unset until ready.
3. For the web edition, run **Book** on `main` with **pages** and paste the contents of `output/preview/pages.txt` into **preview**. The workflow uses the reviewed PDF, Markdown and manifest from that run. A missing artifact, a different commit or a changed PDF checksum stops publication. If the build has expired or the commit has changed, preview a fresh build first. Check the published contents, downloads, source links, page revisions, edits and issue links. Keep the entire site relative to the repository path.
4. For a release, select an existing reviewed `v*` tag and run **draft-release**. Review the attached PDF, marked Markdown and manifest, add release notes, and publish the draft separately. The workflow never creates a tag or publishes a release.

A chapter permalink records the Markdown revision. A release tag identifies the complete edition, including the renderer, source pins and illustrations. Do not move a published tag. Rebuilds include timestamps; compare hashes against the manifest from the same build.
