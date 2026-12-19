# Package Photo Curator for ChatGPT

Use Python 3.9+ and PyYAML 6 on the build machine. From the repository root:

```sh
python3 -m unittest discover -s scripts/releases
python3 scripts/releases/photo_curator_zip.py --repo . --commit "$(git rev-parse HEAD)" --out is-photo-curator.zip
```

Use the full reviewed Git commit, not a worktree export. Only that commit’s skill subtree and repository license are included. Untracked files, sample inputs and the surrounding repository are not included. The builder verifies the declared runtime revision and every runtime checksum without running the skill; it reads back and compares every member. A byte-identical rerun is safe; a conflicting output is not overwritten. The JSON receipt describes the **actual** source and digest. Do not use the GitHub-generated “Source code (zip)” archive for installation.

[OpenAI’s bundle specification](https://developers.openai.com/api/docs/guides/tools-skills/#create-a-skill) describes an enclosing skill directory with a single `SKILL.md` and its resources. This builder uses the API’s published limits (500 files, 25 MB per file, 50 MB ZIP) as a conservative compatibility check, not as a statement of ChatGPT plan limits. [Skills in ChatGPT](https://help.openai.com/en/articles/20001066-skills-in-chatgpt) describes file upload, scanning and workspace availability. Building the ZIP does **not** upload, approve, install or publish the skill.
