# Changelog

## 0.1.0 (2026-11-28)

First version.

- `record`: preload hook that records calls into chosen packages, including
  chains of calls on returned objects, async results and thrown errors, with
  secret redaction
- `check`: replays recorded calls on the recorded and target versions in
  isolated sandboxes, ignores unstable calls, and reports grouped changes with
  severities, callsites and examples
- `review`: checks every upgraded dependency between two git revisions
- `stats` and `clean`
- Text, Markdown and JSON reports
- GitHub Action for Dependabot and Renovate pull requests
- Programmatic API
- Runnable demo app in `examples/quickcart`
