---
trigger: always_on
---

# Auto-Commit and Push to GitHub (`development`)

Whenever you complete code modifications or file changes in this workspace (`NIDO-TECHNOLOGIES`), unless the user explicitly asks not to commit/push for a specific task:
1. Ensure the active branch is `development` (do not push directly to `main` unless explicitly instructed).
2. Stage all relevant modified/added files (`git add -A` or targeted paths if untracked files are intentionally excluded).
3. Create a clear, concise commit message summarizing the changes (`git commit -m "..."`).
4. Push the commit directly to GitHub (`git push origin development`) without waiting to be asked so it automatically deploys to the development environment.

