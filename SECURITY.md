# Security policy

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository. You will get a reply
within a few days.

## What to keep in mind when using shadow-upgrade

- **Recordings contain real arguments and results** from your app. Known secret
  formats and sensitive keys are redacted, but redaction is pattern-based. Review
  `.shadow/` before committing it, and add your own keys with `--redact-keys`.
- **Replay runs package code.** The versions are installed with
  `--ignore-scripts` and run in a separate process with a minimal environment.
  On Node 22.13 or newer (23.5+), that process also runs under Node's
  permission model: it may read only shadow-upgrade itself, the package under
  test and its job file, and write only its output file. Writing other files,
  starting processes or worker threads and loading native addons are blocked,
  and such calls are reported as "not replayed".
- **The permission model is not a complete sandbox.** It does not restrict
  network access, and a library that catches the blocked operation and carries
  on can behave differently than in your app. Older Node versions have no
  permission model, so `check` and `review` refuse to replay there unless you
  pass `--no-sandbox`, which replays unconfined. Only check packages you would
  install anyway, and use `--no-sandbox` only for a library you trust that
  needs it.
- **Do not record packages with side effects** (email, payments, databases):
  replaying them repeats the side effect.
- **`--explain` stays on your machine.** It talks only to a model at a
  loopback address (`localhost`, `127.0.0.1`, `::1`) and refuses anything else
  before it runs. It sends each change's label, summary, one recorded example
  (after redaction) and the related changelog lines, never source code. The
  model's answer can be influenced by text in a package's changelog, so it is
  labelled as a guess and shown only as code in pull request comments.
