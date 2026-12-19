# Package Photo Curator for ChatGPT

Use Python 3.9+; the release code does not need pip packages. From the repository root:

```sh
python3 -m unittest discover -s scripts/releases
python3 scripts/releases/photo_curator_zip.py --repo . --commit "$(git rev-parse HEAD)" --out is-photo-curator.zip
```

Use the full reviewed Git commit, not a worktree export. Only that commit’s skill subtree and repository license are included. Untracked files, sample inputs and the surrounding repository are not included. The builder verifies the declared runtime revision and every runtime checksum without running the skill; it reads back and compares every member. A byte-identical rerun is safe; a conflicting output is not overwritten. The JSON receipt describes the **actual** source and digest. Do not use the GitHub-generated “Source code (zip)” archive for installation. This product-specific validator requires the repository’s two single-line plain-string front-matter keys (`name` and `description`); it is not a generic YAML/Skill validator.

[OpenAI’s bundle specification](https://developers.openai.com/api/docs/guides/tools-skills/#create-a-skill) describes an enclosing skill directory with a single `SKILL.md` and its resources. This builder uses the API’s published limits (500 files, 25 MB per file, 50 MB ZIP) as a conservative compatibility check, not as a statement of ChatGPT plan limits. [Skills in ChatGPT](https://help.openai.com/en/articles/20001066-skills-in-chatgpt) describes file upload, scanning and workspace availability. Building the ZIP does **not** upload, approve, install or publish the skill.

## Labs Downloads catalog

```sh
python3 scripts/releases/labs_downloads.py --repo . --baseline b860aef70a1d26edc7af4731b44170f1e93c255f
```

Dry run reads public GitHub release metadata and the local `refs/remotes/origin/main`; it never uploads. It prints the upcoming exact release and attached file sizes/digests. The first release packages the chosen baseline; no backfill. Subsequent runs handle **one** eligible first-parent Photo Curator commit in order. A multi-commit push does not drop Photo Curator updates. A genuinely invalid earlier Photo Curator package stops that queue. When it is empty, a newer verified Recorder build triggers a catalog refresh; an unpublished Recorder commit does not hold up Photo Curator.

Each date-independent tag is `labs-downloads-<full-main-commit>-r<Recorder build number>`, with GitHub serving the downloads. A Photo Curator change gets a newly built skill ZIP. The catalog links to the latest independently verified Recorder build from the catalog commit’s first-parent history, never runs or signs a mobile build. It labels a Recorder pointer older than current Recorder source as the last verified preview build. A later signed build refreshes the catalog even at the same source commit. When Recorder alone updates, the catalog links to the unchanged Curator ZIP by original tag, digest and size. Unavailable or mismatched assets are never passed off as new. Other examples link to their source and setup instructions, not invented binaries. Use `/releases/latest` for the current directory; exact old releases are not retagged/rerolled. Do not install GitHub's automatically created source archive as a skill.

Production scheduling is in the trusted private GitLab policy. The publish flag is limited to protected scheduled main of that project and uses a secret supplied by that job, not in Git. GitLab never stores a release asset: temporary runner working files only; no GitLab download links, artifacts, caches or package registry. The release is staged as a GitHub draft; retries upload only missing files to a matching draft. It freezes the chosen Recorder tag and digest before upload, so a newer compatible build does not break an unrelated retry. Verification errors stop the job. An operator must reconcile a conflicting/incomplete draft before a future scheduled attempt; do not overwrite a published tag.
