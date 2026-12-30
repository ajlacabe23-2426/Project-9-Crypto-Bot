"""Stream fixed Kraken OHLCVT members into an offline, paired timing study."""
import argparse
import datetime as dt
import json
import math
import os
import pathlib
import stat
import sys
import zipfile

PAIRS = ('ADA', 'BTC', 'ETH', 'LINK', 'LTC', 'SOL', 'XRP')
DAY = 86400
END = int(dt.datetime(2026, 10, 1, tzinfo=dt.timezone.utc).timestamp())
START = END - 180 * DAY
WARMUP = START - 90 * DAY


class Incomplete(Exception):
    pass


def require(ok):
    if not ok:
        raise ValueError('invalid archive')


def member(z, pair, minutes):
    symbols = ('XBT', 'BTC') if pair == 'BTC' else (pair,)
    names = {f'{symbol}USD_{minutes}.csv' for symbol in symbols}
    found = [a for a in z.infolist() if a.filename.rsplit('/', 1)[-1] in names]
    if not found:
        raise Incomplete()
    require(len(found) == 1)
    entry = found[0]
    require(0 < entry.file_size <= 300_000_000 and not entry.flag_bits & 1)
    require(not stat.S_ISLNK(entry.external_attr >> 16))
    return entry


def read_rows(z, pair, minutes):
    begin = WARMUP if minutes == 1440 else START
    step = minutes * 60
    data = []
    # No extraction. Read to EOF so zipfile also checks the member CRC.
    with z.open(member(z, pair, minutes)) as stream:
        while True:
            raw = stream.readline(1025)
            if not raw:
                break
            require(len(raw) <= 1024)
            row = raw.strip().split(b',')
            require(len(row) == 7 and row[0].isdigit())
            t = int(row[0])
            if t < begin or t >= END:
                continue
            require(t % step == 0 and (not data or data[-1][0] < t))
            require(row[6].isdigit())
            values = list(map(float, row[1:6]))
            o, h, lo, c, v = values
            require(all(math.isfinite(x) and x > 0 for x in values))
            require(lo <= min(o, c) <= max(o, c) <= h and 0 < int(row[6]) < 2**53)
            data.append([t, *values, int(row[6])])
    if len(data) != (END - begin) // step:
        raise Incomplete()
    return data


def archive(path):
    p = pathlib.Path(path).absolute()
    require(p.resolve() == p)
    with os.fdopen(os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
        before = os.fstat(f.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid())
        require(0 < before.st_size <= 16_000_000_000 and not before.st_mode & 0o022)
        with zipfile.ZipFile(f) as z:
            require(len(z.infolist()) <= 100_000)
            def panel(minutes):
                return {pair+'/USD': read_rows(z, pair, minutes) for pair in PAIRS}
            daily = panel(1440)
            try:
                minutes, bars = 15, panel(15)
            except Incomplete:
                # Coverage only, before any P/L. Never convert hourly data to quarters.
                minutes, bars = 60, panel(60)
        after = os.fstat(f.fileno())
        require(before.st_mtime_ns == after.st_mtime_ns and before.st_size == after.st_size)
    return dict(minutes=minutes, daily=daily, bars=bars)


if __name__ == '__main__':
    args = argparse.ArgumentParser()
    args.add_argument('--archive', required=True)
    args.add_argument('--confirm-permitted', action='store_true', required=True)
    try:
        result = archive(args.parse_args().archive)
        json.dump(result, sys.stdout, allow_nan=False, separators=(',', ':'))
    except Incomplete:
        sys.exit('Incomplete native history. No missing prices reconstructed.')
    except Exception:
        sys.exit('Archive refused. Check owner, format, permissions and integrity.')
