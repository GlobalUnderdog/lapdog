# The CLI acts on GitHub as the Author, through `gh`

Every GitHub call the CLI makes runs through the Author's own GitHub CLI login: pushing the branch, reading and posting Commit Statuses, the pull request comment, image uploads and rulesets. lapdog ships no GitHub secret, and the CLI never sends the `gh` token anywhere. All calls go through `src/lib/clis/gh.ts`.

## Why

- **No secret to ship.** A CLI cannot keep a GitHub App's private key secret. Using the login the Author already has means there is nothing to distribute or rotate.
- **It is all GitHub asks for.** "Users with push access in a repository can create commit statuses" ([commit statuses](https://docs.github.com/en/rest/commits/statuses)). A lapdog status is the Author's own claim, posted under their name.
- **Each Author's budget carries their own Runs.** All content creation is capped at 500 requests an hour, per user or per App installation ([rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)). Ten Checks a push, ten pushes an hour and five agents is 500 statuses. On one shared installation that would hit the cap. On each Author's token it does not.
- **Images need it.** `gh pr comment --attach` uploads screenshots to a pull request for anyone with push access ([attaching files with GitHub CLI](https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli)).

## Considered Options

- **Call the REST API directly with a token lapdog stores.** Rejected: lapdog would have to obtain, store and refresh a token, which is the `gh` login again with more code.
- **Post through a lapdog GitHub App from a server.** Rejected for the CLI: it needs a server, and every Author would share one rate-limit budget. lapdog Cloud's server does act as a GitHub App, but only to check who may open a page. It never posts for an Author.

## Consequences

- `checks`, `screens`, `summary`, `protect` and `run --status` need `gh` installed and logged in. `run`, `rerun`, `sessions`, `init`, `share` and `auth login` do not.
- A machine without a usable `gh` login, such as some cloud agent sandboxes, can still write Records and use `lapdog share`, but cannot post Commit Statuses.
- When `gh` is missing, the error must say to install it, not to log in.
