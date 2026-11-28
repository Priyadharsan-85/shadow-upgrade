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
  `--ignore-scripts` and run in a separate process with a minimal environment,
  but that process is not a security sandbox. Only check packages you would
  install anyway.
- **Do not record packages with side effects** (email, payments, databases):
  replaying them repeats the side effect.
