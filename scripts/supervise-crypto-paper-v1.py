#!/usr/bin/env python3
"""Linux paper-only supervisor. No broker; same-day replay rules remain in V1."""
import argparse
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import uuid

SAFE = dict(researchOnly=True, realOrdersCreated=0, brokerConnected=False,
            executionAllowed=False, productionGate="NO_GO")
ROOT = Path(__file__).resolve().parent
UTC = dt.timezone.utc

def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def private(path, kind):
    s = path.lstat()
    require(kind(s.st_mode) and s.st_uid == os.getuid() and not s.st_mode & 0o077,
            "Unsafe private path")
    return s

def private_json(path, limit=2_000_000):
    s = private(path, stat.S_ISREG)
    require(s.st_size <= limit, "Oversized private JSON")
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    require(len(raw) <= limit, "Oversized private JSON")
    return json.loads(raw)

def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def gate(root):
    # Never unlink gate files; all cooperating invocations lock the same inode.
    target = root.with_name(root.name + ".p9-supervisor.lock")
    fd = os.open(target, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid()
                and not s.st_mode & 0o077 and s.st_nlink == 1, "Unsafe supervisor gate")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except BaseException:
        os.close(fd)
        raise

def boot():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()

def identity(pid):
    try:
        raw = Path(f"/proc/{pid}/stat").read_text()
    except FileNotFoundError:
        return None
    # A zombie may be known dead but treat it as active until reaped.
    return raw[raw.rfind(")") + 2:].split()[19]

def inspect_orphan(path):
    if not os.path.lexists(path):
        return None
    private(path, stat.S_ISDIR)
    require(sorted(p.name for p in path.iterdir()) == ["owner.json"],
            "Unknown or partial lock; operator review required")
    owner = private_json(path / "owner.json", 1024)
    require(set(owner) == {"schema", "pid", "start", "boot", "pidNamespace"} and
            owner["schema"] == "project9-managed-lock-v1" and
            type(owner["pid"]) is int and 1 < owner["pid"] <= 2**31-1 and
            isinstance(owner["start"], str) and owner["start"].isascii() and owner["start"].isdigit()
            and owner["boot"] == boot() and owner["pidNamespace"] == os.readlink("/proc/self/ns/pid"), "Unrecognized lock or boot changed; operator review required")
    require(identity(owner["pid"]) != owner["start"], "Managed writer still active")
    return owner

def recover_locks(cycle, data):
    # Called only while holding both kernel gates. Inspect EVERY lock and
    # staging artifact before altering anything. Never recover legacy locks.
    paper = cycle / "paper"
    if os.path.lexists(paper):
        private(paper, stat.S_ISDIR)
        require(all(p.name in {"paper.json", ".lock"} for p in paper.iterdir()), "Interrupted paper staging; review required")
    require(all(p.name in {"config.json", "health.json", "paper", ".lock"} for p in cycle.iterdir()), "Interrupted cycle staging; review required")
    require(all(p.name == ".lock" or (p.name.startswith("daily-") and len(p.name) == 16)
                for p in data.iterdir()), "Interrupted snapshot staging; review required")
    paths = [cycle / ".lock", data / ".lock", paper / ".lock"]
    found = [(p, inspect_orphan(p)) for p in paths]
    recovered = []
    for p, owner in found:
        if owner is None:
            continue
        require(inspect_orphan(p) == owner, "Lock changed during recovery")
        (p / "owner.json").unlink()
        p.rmdir()
        sync_dir(p.parent)
        recovered.append("cycle" if p.parent == cycle else "snapshot" if p.parent == data else "paper")
    return recovered

def run_supervisor(cycle, data, reports, node):
    require(sys.platform == "linux", "Linux required")
    for p in (cycle, data, reports):
        private(p, stat.S_ISDIR)
        require(p == p.resolve(), "Explicit canonical private paths required")
    require(all(a != b and a not in b.parents for i,a in enumerate((cycle,data,reports)) for j,b in enumerate((cycle,data,reports)) if i != j),
            "Roots must be distinct and non-nested")
    report = dict(schema="project9-paper-supervisor-v1", checkedAt=dt.datetime.now(UTC).isoformat(),
                  status="REVIEW_REQUIRED", recoveredLocks=[], cycleStatus=None, reason=None, **SAFE)
    fds = []
    try:
        # Lock canonical roots in stable ordering, preserve descriptors in the
        # worker even if the supervisor is killed.
        for p in sorted((cycle, data)):
            fds.append(gate(p))
        cfg = private_json(cycle / "config.json")
        require(cfg.get("schema") == "project9-paper-cycle-v1" and cfg.get("snapshotDirectory") == str(data)
                and all(cfg.get(k) is v if isinstance(v, bool) else cfg.get(k) == v for k,v in SAFE.items()),
                "Invalid frozen cycle config")
        # Do not clear known locks after the experiment has already missed a day.
        expected = (dt.datetime.now(UTC).date() - dt.timedelta(days=1)).isoformat()
        ledger = cycle / "paper" / "paper.json"
        if os.path.lexists(ledger):
            private(ledger.parent, stat.S_ISDIR)
            old = private_json(ledger, 64*1024*1024)
            require(old.get("schema") == "project9-paper-checkpoint-v1" and old.get("productionGate") == "NO_GO"
                    and old.get("realOrdersCreated") == 0 and old.get("executionAllowed") is False, "Unsafe ledger")
            prior = old["report"]["config"]["evaluationThrough"]
            require(prior in (expected,(dt.date.fromisoformat(expected)-dt.timedelta(days=1)).isoformat()), "Missed or stale day; no catch-up")
        else:
            require(cfg["evaluationFrom"] in (expected,dt.datetime.now(UTC).date().isoformat()), "Missed initial day; no catch-up")
        report["recoveredLocks"] = recover_locks(cycle, data)
        proc = subprocess.run([node,str(ROOT/"run-crypto-managed-worker-v1.mjs"),"--cycle-dir",str(cycle),
            "--snapshot-dir",str(data),"--confirm-permitted"],pass_fds=tuple(fds),capture_output=True,text=True,timeout=220)
        require(proc.returncode == 0, "Worker failed; inspect journal and health receipt")
        r = json.loads(proc.stdout)
        require(all(r.get(k) is v if isinstance(v,bool) else r.get(k)==v for k,v in SAFE.items())
                and r.get("status") in ("WAITING_FOR_FIRST_COMPLETED_DAY","PAPER_ADVANCED","ALREADY_APPLIED"), "Invalid worker receipt")
        report["cycleStatus"] = r["status"]
        report["status"]="OK"
    except Exception as e:
        # Don't copy raw provider or subprocess data into a report.
        report["reason"] = str(e)[:300] if isinstance(e,RuntimeError) else type(e).__name__
    finally:
        for fd in reversed(fds):
            os.close(fd)
    return report

def write_receipt(root, r):
    # Per-attempt durable publication; interrupted tmp remains evidence.
    name = "attempt-" + uuid.uuid4().hex
    tmp = root / (name+".tmp")
    fd = os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"w") as stream:
        json.dump(r,stream,indent=2)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.link(tmp,root/(name+".json"))
    tmp.unlink()
    sync_dir(root)

def main():
    p=argparse.ArgumentParser(allow_abbrev=False)
    p.add_argument("--cycle-dir",required=True,type=Path)
    p.add_argument("--snapshot-dir",required=True,type=Path)
    p.add_argument("--report-dir",required=True,type=Path)
    p.add_argument("--confirm-permitted",required=True,action="store_true")
    v=p.parse_args()
    node=shutil.which("node")
    require(node is not None,"Node required")
    r=run_supervisor(v.cycle_dir,v.snapshot_dir,v.report_dir,node)
    write_receipt(v.report_dir,r)
    print(json.dumps(r,indent=2))
    return 0 if r["status"]=="OK" else 2

if __name__=="__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print("Supervisor refused:",type(e).__name__,file=sys.stderr)
        sys.exit(1)
