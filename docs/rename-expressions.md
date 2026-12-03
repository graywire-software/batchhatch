# Rename expressions

Enter expressions in **Add text** with Prefix, Suffix or Rename. Extensions stay
intact. Every expression needs an opening and closing dollar sign. A lone dollar
sign, an incomplete expression or an unknown function stays literal. Expressions
are not evaluated in Replace text.

## Sequential numbers

`$nn$` produces 01, 02, … in displayed batch order. Each `n` adds one digit of
minimum padding. `$nnn(14)$` produces 014, 015, …; `$n(0)$` produces 0, 1, ….
Parentheses are optional when no starting value is supplied; `$nn()$` also starts
at 01. Explicit starting values must be nonnegative whole numbers inside
parentheses. The old `$nnn14$` spelling is now literal text.

Numbers grow beyond their padding width. Multiple number expressions use the
same file index with their own starting values. Removing a file recalculates
the sequence. Duplicate names and existing destinations block Hatch.

## Dates

The syntax follows [Kustom’s df reference](https://docs.kustom.rocks/docs/reference/functions/df/).
`$df(yyyy-MM-dd)$` inserts the local date. For example, with **Rename** selected,
`Project-$df(yyyy-MM-dd)$-$nnn(14)$` produces `Project-2026-10-15-014.webp`
for the first WebP file on October 15, 2026.

The date/time is captured once for the preview and reused when Hatch runs,
including in the conversion worker. Waiting across midnight does not change the
reviewed filenames. Changing settings or the file list produces a fresh preview.
Dates are the current local date/time, not file creation dates, modification dates
or image metadata. Presets save the expression, not the captured date.

| Codes | Meaning in batchhatch |
| --- | --- |
| `y`, `yy`, `yyyy` | Year, two digits, at least four digits |
| `M`, `MM`, `MMM`, `MMMM` | Month number, padded number, short/long name |
| `d`, `dd` | Day of month |
| `E`, `EE`, `EEE`, `EEEE` | Short weekday name; four letters selects the long name |
| `D`, `DDD` | Day of year, optionally padded to three digits |
| `w`, `ww` | ISO week number, optionally padded |
| `e`, `f` | Locale-based weekday number; ISO weekday (Monday = 1) |
| `F`, `o` | Seven-day block within month (1–5); days in month |
| `h`, `hh`, `k`, `kk` | Locale-based hour and alternate hour cycle |
| `H`, `HH` | Hour from 0–23, optionally padded |
| `m`, `mm`, `s`, `ss` | Minutes/seconds, optionally padded |
| `a`, `A` | AM/PM in 12-hour locales; AM/PM regardless of locale |
| `S`, `Z` | Unix seconds; timezone offset in seconds east of UTC |
| `z`, `zzzz` | Short/long timezone name |
| `W` | Locale-based hour and minute separated by a colon |

Month/day names and hour style use the app runtime’s locale; dates use the local
timezone. `h` uses 1–12 or 0–23; `k` uses 0–11 or 1–24. Week numbering is ISO;
batchhatch has no separate KWGT week/clock settings.

The optional second argument accepts fixed fields (`y`, `M`, `d`, `h`, `m`, `s`)
or relative changes. `$df(yyyy-MM-dd, 2030y6M20d)$` specifies a date;
`$df(yyyy-MM-dd, a1d)$` means tomorrow, and `r2M` means two months earlier.
`a` adds and `r` subtracts; relative units also accept `w` for weeks. Units after
an operator keep that direction until another operator appears. Omitted fixed
fields retain the current value. Month/year changes clamp to the last valid day;
calendar-day changes preserve local clock time across daylight-saving changes.

Double quotes can enclose the format or date argument. Use single quotes inside
the format for literal words, such as `$df("yyyy-MM-dd 'at' HH-mm")$`. Quote a
format containing a comma. Two single quotes produce a literal apostrophe.

Use filename-safe separators: `$df(yyyy-MM-dd_HH-mm-ss)$`. Slashes and colons
produce filename conflicts, as do empty names and duplicates. Invalid dates or
unsupported date codes show an error and disable Hatch until corrected. Other
Kustom functions, nested expressions and executable code are not supported.

Presets use schema 6. Older development presets are rejected without migration.
