#!/usr/bin/env python3
"""Read-only historical data and paper calendar downloader; no order endpoints or SDK."""
import csv, json, os, sys, time
from datetime import datetime
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from zoneinfo import ZoneInfo

URL="https://data.alpaca.markets/v2/stocks/bars"
SYMBOLS=("SPY","QQQ","IWM","DIA")
def main():
    key=os.environ.get("PROJECT10_ALPACA_KEY_ID")
    secret=os.environ.get("PROJECT10_ALPACA_SECRET_KEY")
    if not key or not secret:
        sys.exit("Set PROJECT10_ALPACA_KEY_ID and PROJECT10_ALPACA_SECRET_KEY locally using paper credentials.")
    params={"symbols":",".join(SYMBOLS),"timeframe":"1Day","start":"2016-01-01T00:00:00Z",
            "end":"2026-12-31T23:59:59Z","feed":"sip","adjustment":"all","limit":"10000"}
    # Read-only paper calendar: verifies that every requested trading session is present.
    calendar_url="https://paper-api.alpaca.markets/v2/calendar?"+urlencode({"start":"2016-01-01","end":"2026-12-31"})
    headers={"APCA-API-KEY-ID":key,"APCA-API-SECRET-KEY":secret}
    try:
        with urlopen(Request(calendar_url,headers=headers),timeout=60) as res:
            expected_dates={x["date"] for x in json.load(res)}
    except HTTPError as exc:
        sys.exit(f"Paper calendar request rejected (HTTP {exc.code}). Verify paper credentials.")
    if not expected_dates:
        sys.exit("Empty paper market calendar; refusing unverified dataset.")
    rows={}
    seen=set()
    while True:
        req=Request(URL+"?"+urlencode(params),headers={"APCA-API-KEY-ID":key,"APCA-API-SECRET-KEY":secret})
        try:
            with urlopen(req,timeout=60) as res: payload=json.load(res)
        except HTTPError as exc:
            sys.exit(f"Data request rejected (HTTP {exc.code}); check entitlement and paper credentials. No secrets logged.")
        for s, seq in payload.get("bars",{}).items():
            for b in seq:
                d=datetime.fromisoformat(b["t"].replace("Z","+00:00")).astimezone(ZoneInfo("America/New_York")).date().isoformat()
                ident=(s,d)
                if ident in rows:
                    sys.exit("Duplicate bar detected; refusing ambiguous data.")
                rows[ident]=(s,d,b["o"],b["c"],b["v"])
        token=payload.get("next_page_token")
        if not token: break
        if token in seen: sys.exit("Repeated pagination token")
        seen.add(token)
        params["page_token"]=token
        time.sleep(.3)
    if not rows: sys.exit("No data returned.")
    for s in SYMBOLS:
        actual={d for sym,d in rows if sym==s}
        if actual != expected_dates:
            sys.exit(f"Calendar mismatch for {s}: {len(expected_dates-actual)} missing, {len(actual-expected_dates)} extra; not saving.")

    out=sys.argv[1] if len(sys.argv)>1 else "equity_daily.csv"
    with open(out,"w",newline="") as f:
        w=csv.writer(f)
        w.writerow(["symbol","date","open","close","volume"])
        w.writerows(rows[k] for k in sorted(rows))
    print(f"Saved {len(rows)} historical bars to {out}. Verify coverage before analysis.")
if __name__=="__main__":
    main()
