#!/usr/bin/env python3
"""Linux paper-only supervisor. No broker; same-day replay rules remain in V1."""
import argparse
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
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
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), "Duplicate JSON keys")
        return obj
    return json.loads(raw, object_pairs_hook=unique)

def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def gate(root):
    # Lock the existing directory inode. No home-directory write is needed.
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        s = os.fstat(fd)
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid()
                and not s.st_mode & 0o077, "Unsafe supervisor gate")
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
    observed = identity(owner["pid"])
    require(observed != owner["start"], "Managed writer still active")
    require(observed is None, "PID reused or ambiguous, review required")
    # Signal zero never terminates a process. A hidden process is not proof of death.
    try:
        os.kill(owner["pid"], 0)
    except ProcessLookupError:
        pass
    else:
        raise RuntimeError("Writer identity unresolved")
    return owner

def recover_locks(cycle, data, expected_pid=None):
    # Called only while holding both kernel gates. Inspect EVERY lock and
    # staging artifact before altering anything. Never recover legacy locks.
    paper = cycle / "paper"
    if os.path.lexists(paper):
        private(paper, stat.S_ISDIR)
        require(all(p.name in {"paper.json", ".lock"} for p in paper.iterdir()), "Interrupted paper staging; review required")
    require(all(p.name in {"config.json", "health.json", "paper", ".lock"} for p in cycle.iterdir()), "Interrupted cycle staging; review required")
    for entry in data.iterdir():
        if entry.name == ".lock":
            continue
        require(entry.name.startswith("daily-") and len(entry.name) == 16,
                "Interrupted snapshot staging; review required")
        require(dt.date.fromisoformat(entry.name[6:]).isoformat() == entry.name[6:],
                "Invalid snapshot date")
        private(entry, stat.S_ISDIR)
    paths = [cycle / ".lock", data / ".lock", paper / ".lock"]
    found = [(p, inspect_orphan(p)) for p in paths]
    require(all(owner is None or owner == found[0][1] for _, owner in found),
            "Inconsistent lock owners, review required")
    if expected_pid is not None:
        require(found[0][1] is not None and all(
            not owner or owner["pid"] == expected_pid for _, owner in found
        ), "No unambiguous crash marker for this worker")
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

def safe(record):
    return isinstance(record, dict) and all(
        type(record.get(k)) is type(v) and record[k] == v for k, v in SAFE.items()
    )

def inspect(cycle, data, node):
    proc = subprocess.run([node, str(ROOT / "inspect-crypto-paper-operations-v1.mjs"),
                           "--cycle-dir", str(cycle), "--snapshot-dir", str(data)],
                          capture_output=True, text=True, timeout=45)
    require(proc.returncode in (0, 2), "Monitor unavailable")
    state = json.loads(proc.stdout)
    require(safe(state) and state.get("schema") == "project9-paper-operations-v1",
            "Invalid monitor report")
    ok = state.get("status") in ("HEALTHY", "WAITING_FOR_FIRST_COMPLETED_DAY",
                                 "AWAITING_SCHEDULED_WINDOW")
    require(ok == (proc.returncode == 0) and ok == (state.get("issues") == []),
            "Monitor status mismatch")
    return state

def launch(cycle, data, node, fds):
    command = [node, str(ROOT / "run-crypto-managed-worker-v1.mjs"),
               "--cycle-dir", str(cycle), "--snapshot-dir", str(data), "--confirm-permitted"]
    with subprocess.Popen(command, pass_fds=tuple(fds), stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True) as worker:
        try:
            output, _ = worker.communicate(timeout=220)
        except BaseException:
            worker.kill()
            worker.wait()
            raise
        return worker.pid, worker.returncode, output

def run_supervisor(cycle, data, reports, node, retry_crash=False):
    require(sys.platform == "linux", "Linux required")
    for p in (cycle, data, reports):
        private(p, stat.S_ISDIR)
        require(p == p.resolve(), "Explicit canonical private paths required")
    require(all(a != b and a not in b.parents for i,a in enumerate((cycle,data,reports)) for j,b in enumerate((cycle,data,reports)) if i != j),
            "Roots must be distinct and non-nested")
    report = dict(schema="project9-paper-supervisor-v1", checkedAt=dt.datetime.now(UTC).isoformat(),
                  status="REVIEW_REQUIRED", workerAttempts=0, recoveredLocks=[], cycleStatus=None, reason=None, **SAFE)
    fds = []
    try:
        # Lock canonical roots in stable ordering, preserve descriptors in the
        # worker even if the supervisor is killed.
        for p in sorted((cycle, data)):
            fds.append(gate(p))
        cfg = private_json(cycle / "config.json")
        require(cfg.get("schema") == "project9-paper-cycle-v1" and cfg.get("snapshotDirectory") == str(data)
                and safe(cfg) and cfg.get("model") in ("BREAKOUT", "MOMENTUM", "VOL_SCALED", "CASH")
                and cfg.get("pairs") == "BTC/USD,ETH/USD,SOL/USD,XRP/USD,LINK/USD,LTC/USD,ADA/USD"
                and all(type(cfg.get(k)) is int and 0 <= cfg[k] <= 100 for k in ("feeBps", "slippageBps")),
                "Invalid frozen cycle config")
        # Do not clear known locks after the experiment has already missed a day.
        today = dt.datetime.now(UTC).date()
        expected = (today - dt.timedelta(days=1)).isoformat()
        ledger = cycle / "paper" / "paper.json"
        if os.path.lexists(ledger.parent):
            private(ledger.parent, stat.S_ISDIR)
        if os.path.lexists(ledger):
            old = private_json(ledger, 64*1024*1024)
            require(old.get("schema") == "project9-paper-checkpoint-v1" and old.get("productionGate") == "NO_GO"
                    and type(old.get("realOrdersCreated")) is int and old["realOrdersCreated"] == 0 and old.get("executionAllowed") is False, "Unsafe ledger")
            prior = old["report"]["config"]["evaluationThrough"]
            require(prior in (expected,(dt.date.fromisoformat(expected)-dt.timedelta(days=1)).isoformat()), "Missed or stale day; no catch-up")
        else:
            require(cfg["evaluationFrom"] in (expected,today.isoformat()), "Missed initial day; no catch-up")
        report["recoveredLocks"] = recover_locks(cycle, data)
        report["workerAttempts"] = 1
        pid, code, output = launch(cycle, data, node, fds)
        if retry_crash and code == -signal.SIGKILL:
            require(dt.datetime.now(UTC).date() == today, "UTC rollover during worker crash")
            report["recoveredLocks"].extend(recover_locks(cycle, data, expected_pid=pid))
            report["workerAttempts"] = 2
            _, code, output = launch(cycle, data, node, fds)
        require(code == 0, "Worker failed, inspect cycle state and health")
        r = json.loads(output)
        require(safe(r) and r.get("schema") == "project9-paper-cycle-health-v1"
                and r.get("status") in ("WAITING_FOR_FIRST_COMPLETED_DAY","PAPER_ADVANCED","ALREADY_APPLIED")
                and safe(r.get("ingestion")) and r["ingestion"].get("through") == expected
                and r == private_json(cycle / "health.json"), "Invalid worker receipt")
        state = inspect(cycle, data, node)
        waiting = r["status"] == "WAITING_FOR_FIRST_COMPLETED_DAY"
        require(state["status"] == ("WAITING_FOR_FIRST_COMPLETED_DAY" if waiting else "HEALTHY")
                and state["snapshotThrough"] == expected and state["lastCycleStatus"] == r["status"]
                and dt.datetime.now(UTC).date() == today, "Post-cycle verification failed")
        report["verifiedThrough"] = expected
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
    p.add_argument("--report-dir",type=Path)
    p.add_argument("--check-only",action="store_true")
    p.add_argument("--retry-crash",action="store_true")
    p.add_argument("--confirm-permitted",action="store_true")
    v=p.parse_args()
    node=shutil.which("node")
    require(node is not None,"Node required")
    if v.check_only:
        if v.retry_crash or v.confirm_permitted or v.report_dir:
            p.error("Read-only check does not accept worker options")
        state = inspect(v.cycle_dir, v.snapshot_dir, node)
        r = dict(schema="project9-paper-watch-v1", checkedAt=state["checkedAt"],
                 status=state["status"], **SAFE)
        print(json.dumps(r))
        if state["issues"]:
            print("P9_PAPER_ALERT", state["status"], file=sys.stderr)
            return 2
        return 0
    if not v.confirm_permitted or not v.report_dir:
        p.error("Worker requires --confirm-permitted and --report-dir")
    r=run_supervisor(v.cycle_dir,v.snapshot_dir,v.report_dir,node,v.retry_crash)
    write_receipt(v.report_dir,r)
    if r["status"] != "OK":
        print("P9_PAPER_ALERT REVIEW_REQUIRED", r["reason"], file=sys.stderr)
    elif r["recoveredLocks"]:
        print("P9_PAPER_RECOVERED", ",".join(r["recoveredLocks"]), file=sys.stderr)
    print(json.dumps(r,indent=2))
    return 0 if r["status"]=="OK" else 2

if __name__=="__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print("P9_PAPER_ALERT SUPERVISOR_REFUSED",type(e).__name__,file=sys.stderr)
        sys.exit(1)
