# Changelog

## [3.0.0] - 2026-11-01

### Changed

- `format()` now defaults to the US order, `MM/DD/YYYY`. Pass a pattern to keep the old order.
- `DEFAULT_FORMAT` follows the new default.
- `parse()` throws a `RangeError` for text that is not a date, instead of returning an invalid date.
- `info()` returns `quarter` instead of `weekend`.
- `toUnix()` returns milliseconds.
- `sortBy()` sorts newest first.
- `weekday` follows ISO 8601: Sunday is 7, not 0.

## [2.5.0] - 2026-08-01

### Added

- `nextBusinessDay()` skips weekends.

## [2.0.0] - 2026-01-01

- `format()` accepts a pattern.

## [1.0.0] - 2025-06-01

- First release.
