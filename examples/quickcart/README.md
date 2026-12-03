# quickcart: a two-minute demo

A tiny "shop" that prints invoice, delivery and receipt dates with `easydate`, a
date library that lives in this repository as a test fixture:

- [`easydate-2`](../../test/fixtures/easydate-2/index.js) formats dates as `DD/MM/YYYY` by default.
- [`easydate-3`](../../test/fixtures/easydate-3/index.js) keeps every function name but
  switches the default to `MM/DD/YYYY`, among other silent changes.

Nothing crashes after the upgrade, and a type checker sees no difference.
`shadow-upgrade` finds the two places that now print the wrong date, and confirms
that `src/checkout.js` (which passes an explicit pattern) is unaffected.

## Run it

From the repository root, build the CLI first:

```bash
npm install && npm run build
```

Then:

```bash
cd examples/quickcart
npm install                # links the easydate 2.0.0 fixture
npm run shadow:record      # runs the shop and records 30 calls
npm run shadow:check       # replays them on easydate 3.0.0
```

`npm run shadow:comment` prints the pull request comment instead, and
`npm run shadow:clean` removes the recording. The scripts run the CLI built in
this repository:

```bash
node ../../dist/cli/index.js record -- node index.js
node ../../dist/cli/index.js check easydate \
  --from-dir ../../test/fixtures/easydate-2 \
  --to-dir ../../test/fixtures/easydate-3
```

Add `--fail-on changed` to the check to get exit code 1.

> **Why `--from-dir`?** The fixture is called `easydate`, and an unrelated
> package with that name exists on npm. Without `--from-dir`, the baseline would
> be installed from npm and every call would look unstable. In a real project
> you would just write `check <package> --to <version>`.
