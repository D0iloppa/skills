#!/usr/bin/env python3
"""에이전트 임시공간 정리 CLI. scan / clean / delete. 표준 라이브러리만 사용.

루트를 가짜로 바꾸려면 TMP_CLEAN_BASE=<dir> (<dir>/home, <dir>/tmp 를 홈·/tmp 대신 쓴다).
"""
import argparse, json, os, re, shutil, sqlite3, sys, time
from pathlib import Path

DAY = 86400
BASE = os.environ.get("TMP_CLEAN_BASE")
HOME = Path(BASE, "home") if BASE else Path.home()
TMP = Path(BASE, "tmp") if BASE else Path("/tmp")
UID = os.getuid()
# ~/.orca/drops 가 심링크일 때 따라가도 되는 실제 경로(정확히 한 곳). 그 밖은 "확인 불가".
DROPS_ROOT = HOME / ".orca/drops"
DROPS_ALLOWED = Path(BASE, "das/drops-home") if BASE else Path("/mnt/wsl/das/dev/.orca/drops-home")
LOG = HOME / ".local/state/tmp-clean.log"
DOC_EXT = {".hwp", ".hwpx", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".pdf", ".odt", ".ods", ".odp"}
CHILD_MIN = 10 << 20  # 사용 중인 세션 안쪽 항목: 이 이상, 3일 넘게 안 바뀐 것만 ask로 낸다
import hashlib
# void-ai-launcher/test/*.test.js 의 fs.mkdtempSync 접두사 (+ mkdtemp 의 6자 접미사)
TEST_RE = re.compile(r"^(vbl-test|vv-t|vb-test|void-chrome|vbo-t)-[A-Za-z0-9]{6}$")
CATS = {"paste": "터미널 붙여넣기 이미지", "attach": "Orca 채팅 첨부", "drops": "Orca drops(끌어놓기)",
        "scratch": "Claude 세션 scratchpad", "testres": "테스트 잔여물"}


def walk_stat(p):
    """(bytes, files, newest mtime, has_doc). 심링크는 따라가지 않는다."""
    st = os.lstat(p)
    size, n, newest, doc = st.st_size, 1, st.st_mtime, False
    if not os.path.isdir(p) or os.path.islink(p):
        return size, n, newest, Path(p).suffix.lower() in DOC_EXT
    for d, dirs, files in os.walk(p):
        for f in dirs + files:
            try:
                s = os.lstat(os.path.join(d, f))
            except OSError:
                continue
            size += s.st_size; n += 1; newest = max(newest, s.st_mtime)
            doc = doc or Path(f).suffix.lower() in DOC_EXT
    return size, n, newest, doc


def live_haystack():
    """실행 중 프로세스의 cmdline·environ·cwd·열린 fd 경로를 한 문자열로. 나와 내 조상은 cwd·fd만."""
    me, anc = os.getpid(), set()
    pid = me
    while pid > 1:
        anc.add(pid)
        try:
            pid = int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[1])
        except Exception:
            break
    out = []
    for e in os.listdir("/proc"):
        if not e.isdigit():
            continue
        d = f"/proc/{e}"
        try:
            if int(e) not in anc:
                for f in ("cmdline", "environ"):
                    out.append(Path(d, f).read_bytes().replace(b"\0", b"\n").decode("utf8", "replace"))
            out.append(os.readlink(f"{d}/cwd"))
            for fd in os.listdir(f"{d}/fd"):
                out.append(os.readlink(f"{d}/fd/{fd}"))
        except OSError:
            pass  # 남의 프로세스·이미 종료
    return "\n".join(out)


def claims():
    """{upload_id: 채팅표시} 또는 None(못 읽음). Orca DB는 mode=ro 로만."""
    try:
        c = sqlite3.connect(f"file:{HOME}/.orca/agent-session-domain.db?mode=ro", uri=True)
        rows = c.execute("select upload_id, session_id from agent_session_attachment_claims").fetchall()
        out = {}
        for up, sid in rows:
            label = sid[:8]
            try:
                r = json.loads(c.execute("select record_json from agent_session_records where session_id=?", (sid,)).fetchone()[0])
                label += " " + os.path.basename(r.get("launchDirectory", ""))
            except Exception:
                pass
            out.setdefault(up, []).append(label.strip())
        c.close()
        return out
    except Exception:
        return None


def transcript_mtime(sid):
    """여러 Claude 설정 홈(~/.claude*)의 transcript 중 가장 늦은 mtime."""
    best = 0
    for h in HOME.glob(".claude*"):
        for t in h.glob(f"projects/*/{sid}.jsonl"):
            best = max(best, t.stat().st_mtime)
    return best


def drops_state():
    """(상태, 이유, 같은 폴더를 가리키는 표기들). 상태: ok / missing / unavailable.
    루트가 실제 폴더면 ok. 심링크면 realpath 가 허용 경로와 정확히 같고 그곳이 폴더일 때만 ok."""
    root = str(DROPS_ROOT)
    if not os.path.lexists(root):
        return "missing", None, [root]
    if not os.path.islink(root):
        return ("ok" if os.path.isdir(root) else "missing"), None, [root]
    link = os.readlink(root)
    link = link if os.path.isabs(link) else os.path.join(os.path.dirname(root), link)
    real = os.path.realpath(root)
    prefixes = list(dict.fromkeys([root, link.rstrip("/"), real]))
    if real != os.path.realpath(DROPS_ALLOWED):
        return "unavailable", f"drops 링크가 허용된 위치가 아닌 곳을 가리킴({link})", prefixes
    if not os.path.isdir(real):
        return "unavailable", f"drops 링크 대상이 없음({link}) — DAS 연결을 확인하세요", prefixes
    return "ok", None, prefixes


def aliases(p):
    """p 와 같은 파일을 가리키는 모든 표기(~/.orca/drops/…, 링크 대상, 실제 경로)."""
    root = str(DROPS_ROOT)
    if p == root or p.startswith(root + os.sep):
        return [pre + p[len(root):] for pre in drops_state()[2]]
    return [p]


def canonical(p):
    """다른 표기로 들어온 drops 경로를 ~/.orca/drops/… 로 되돌린다."""
    root = str(DROPS_ROOT)
    for pre in drops_state()[2][1:]:
        if p == pre or p.startswith(pre + os.sep):
            return root + p[len(pre):]
    return p


def candidates():
    """(category, path) — 정해진 루트의 직계 항목만. 소켓·락·모르는 접두사는 제외."""
    def kids(root, cat, ok=lambda n: True, follow_root=False):
        # /tmp 는 root 소유 sticky 디렉터리라 루트 소유자 검사 대상이 아니다(항목 소유자만 본다)
        if (os.path.islink(root) and not follow_root) or not os.path.isdir(root) or (root != TMP and os.stat(root).st_uid != UID):
            return
        for n in sorted(os.listdir(root)):
            p = os.path.join(root, n)
            m = os.lstat(p)
            if m.st_uid == UID and ok(n) and (os.path.islink(p) or os.path.isdir(p) or os.path.isfile(p)):
                if not n.endswith((".lock", ".sock")):
                    yield cat, p
    yield from kids(TMP, "paste", lambda n: n.startswith("orca-paste-"))
    yield from kids(TMP, "testres", lambda n: TEST_RE.match(n) and os.path.isdir(os.path.join(TMP, n)) and not os.path.islink(os.path.join(TMP, n)))
    yield from kids(HOME / ".orca/agent-session-attachments", "attach")
    if drops_state()[0] == "ok":  # 심링크 루트는 허용된 한 곳일 때만(kids 의 심링크 검사를 이 루트에만 푼다)
        yield from kids(DROPS_ROOT, "drops", follow_root=True)
    cl = TMP / f"claude-{UID}"
    for proj in [p for _, p in kids(cl, "x") if os.path.isdir(p) and not os.path.islink(p)]:
        yield from kids(proj, "scratch")


def judge(cat, p, hay, cl, now):
    size, n, mt, doc = walk_stat(p)
    name = os.path.basename(p)
    meta = {}
    if cat == "scratch":
        mt = max(mt, transcript_mtime(name))
    age = (now - mt) / DAY
    if cat == "attach" and os.path.isdir(p) and not os.path.islink(p):  # 경로가 업로드 ID 폴더라 안의 파일 이름을 보여 준다(판정과 무관)
        fs = sorted(os.listdir(p))
        meta["names"] = fs[:5] + ([f"…외 {len(fs) - 5}개"] if len(fs) > 5 else [])
    if any(a in hay for a in aliases(p)) or (cat == "scratch" and name in hay):
        v, why = "keep", "실행 중이거나 열려 있음"
    elif age < 1:
        v, why = "keep", "최근 24시간 안에 바뀜"
    elif cat == "drops":
        v, why = "ask", "원본이 여기뿐일 수 있음(항상 사람이 결정)"
    elif cat == "attach":
        if cl is None:
            v, why = "ask", "Orca DB를 못 읽어 채팅 소속을 알 수 없음"
        elif name in cl:
            v, why = "ask", "채팅에 속함: " + ", ".join(cl[name]); meta["chats"] = cl[name]
        elif age >= 7:
            v, why = "safe", "어느 채팅에도 속하지 않고 7일 넘음"
        else:
            v, why = "ask", "7일 안 됨(Orca가 7일 뒤 스스로 정리)"
    elif cat == "scratch" and doc:
        v, why = "ask", "문서류(hwp/docx/xlsx/pdf 등)가 들어 있음"
    elif age >= (1 if cat == "testres" else 7):
        v, why = "safe", f"{int(age)}일 넘게 안 쓰임"
    else:
        v, why = "ask", "7일 안 됨"
    return {"path": p, "category": cat, "bytes": size, "files": n, "last_used": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(mt)),
            "age_days": round(age, 1), "verdict": v, "reason": why, **meta}


def children(parent, hay, now):
    """keep인 scratch 세션의 scratchpad 직계 항목 중 오래되고 큰 것 → ask(절대 safe 아님)."""
    sp = os.path.join(parent["path"], "scratchpad")
    if os.path.islink(sp) or not os.path.isdir(sp):
        return []
    out = []
    for n in sorted(os.listdir(sp)):
        p = os.path.join(sp, n)
        m = os.lstat(p)
        if m.st_uid != UID or any(a in hay for a in aliases(p)) or not (os.path.islink(p) or os.path.isdir(p) or os.path.isfile(p)):
            continue
        size, files, mt, doc = walk_stat(p)
        age = (now - mt) / DAY
        if age >= 3 and size >= CHILD_MIN:
            out.append({"path": p, "category": "scratch", "parent": parent["path"], "bytes": size, "files": files,
                        "last_used": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(mt)), "age_days": round(age, 1),
                        "verdict": "ask", "reason": f"사용 중인 세션의 오래된 파일({int(age)}일 안 바뀜)" + (" · 문서류(hwp/docx/xlsx/pdf 등)가 들어 있음" if doc else "")})
    return out


def mark_duplicates(items):
    """drops 에서 크기가 같은 파일끼리만 sha256 비교. 판정은 그대로 ask."""
    by = {}
    for i in items:
        if i["category"] == "drops" and i["bytes"] and os.path.isfile(i["path"]) and not os.path.islink(i["path"]):
            by.setdefault(i["bytes"], []).append(i)
    for grp in (g for g in by.values() if len(g) > 1):
        h = {}
        for i in grp:
            d = hashlib.sha256()
            with open(i["path"], "rb") as f:
                for blk in iter(lambda: f.read(1 << 20), b""):
                    d.update(blk)
            h.setdefault(d.hexdigest(), []).append(i)
        for same in (g for g in h.values() if len(g) > 1):
            for i in same:
                i["duplicates"] = [o["path"] for o in same if o is not i]
                i["reason"] += " · 내용이 같은 파일: " + ", ".join(os.path.basename(o) for o in i["duplicates"])


def discover(only=None):
    hay, cl, now = live_haystack(), claims(), time.time()
    out = []
    for c, p in candidates():
        if only is not None and not any(o == p or o.startswith(p + os.sep) for o in only):
            continue
        i = judge(c, p, hay, cl, now)
        if only is None or p in only:
            out.append(i)
        if c == "scratch" and i["verdict"] == "keep":
            out += [k for k in children(i, hay, now) if only is None or k["path"] in only]
    if only is None:
        mark_duplicates(out)
    return out


def human(b):
    for u in ("B", "KB", "MB", "GB"):
        if b < 1024 or u == "GB":
            return f"{b:.0f}{u}" if u == "B" else f"{b:.1f}{u}"
        b /= 1024


def unavailable(cat):
    return drops_state()[1] if cat == "drops" and drops_state()[0] == "unavailable" else None


def cmd_scan(a):
    items = discover()
    cats = []
    for c, label in CATS.items():
        its = [i for i in items if i["category"] == c and "parent" not in i]  # 자식은 부모에 포함돼 있어 합계에서 제외
        kids = [i for i in items if i["category"] == c and "parent" in i]
        vs = {v: {"count": sum(i["verdict"] == v for i in its), "bytes": sum(i["bytes"] for i in its if i["verdict"] == v)} for v in ("safe", "ask", "keep")}
        cats.append({"id": c, "label": label, "count": len(its), "bytes": sum(i["bytes"] for i in its),
                     "last_used": max((i["last_used"] for i in its), default=None), "verdicts": vs,
                     "ask_children": {"count": len(kids), "bytes": sum(i["bytes"] for i in kids)},
                     **({"unavailable": bad} if (bad := unavailable(c)) else {})})
    safe = sum(i["bytes"] for i in items if i["verdict"] == "safe")
    if a.json and a.top:  # 패널용 축소 출력: 요약 1줄 + 크기순 상위 N개(keep 제외)를 항목당 1줄로
        # 분류를 고르면 keep 도 포함(이유와 함께). 전체 보기는 keep 제외.
        pool = sorted((i for i in items if (i["category"] == a.category if a.category else i["verdict"] != "keep")), key=lambda i: -i["bytes"])
        page = pool[a.offset:a.offset + a.top]
        rest = pool[a.offset + a.top:]
        dump = lambda o: json.dumps(o, ensure_ascii=False, separators=(",", ":"))
        print(dump({"scanned_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "safe_bytes": safe, "categories": cats,
                    "omitted": {"count": len(rest), "bytes": sum(i["bytes"] for i in rest)}, "items": len(page),
                    "total": len(pool), "offset": a.offset}))
        for i in page:
            print(dump({k: i[k] for k in ("path", "category", "bytes", "last_used", "verdict", "reason", "names") if k in i}))
        return 0
    if a.json:
        print(json.dumps({"scanned_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "safe_bytes": safe, "categories": cats, "items": items}, ensure_ascii=False, indent=1))
        return 0
    for c in cats:
        v = c["verdicts"]
        ch = c["ask_children"]
        if c.get("unavailable"):
            print(f"{c['label']:<22}확인 불가: {c['unavailable']}")
            continue
        print(f"{c['label']:<22}{c['count']:>5}개 {human(c['bytes']):>8}  " + "  ".join(f"{k} {v[k]['count']}/{human(v[k]['bytes'])}" for k in v)
              + (f"  (keep 안의 ask {ch['count']}/{human(ch['bytes'])} 포함됨)" if ch["count"] else ""))
    print(f"\n바로 확보 가능(safe): {human(safe)}")
    ask = sorted((i for i in items if i["verdict"] == "ask"), key=lambda i: -i["bytes"])
    for i in ask[:10]:
        print(f"  ask {human(i['bytes']):>8}  {i['last_used'][:10]}  {i['path']}  — {i['reason']}")
    return 0


def remove(p):
    if os.path.islink(p) or not os.path.isdir(p):
        os.unlink(p)  # 링크 자체만
    else:
        shutil.rmtree(p)  # 내부 심링크도 따라가지 않음


def delete(paths, allowed, dry):
    """삭제 직전에 다시 판정한다. 열거된 항목이 아니면(루트 밖·루트 자체·모르는 접두사) 거부."""
    orig = [os.path.abspath(p) for p in paths]
    paths = [canonical(p) for p in orig]  # drops 는 ~/.orca/drops, 링크 대상, 실제 경로 어느 표기로 와도 같은 항목
    found = {i["path"]: i for i in discover(set(paths))}
    res = {"dry_run": dry, "deleted": [], "refused": [], "freed_bytes": 0}
    for o, p in zip(orig, paths):
        i = found.get(p)
        if not i:
            bad = unavailable("drops") if p.startswith(str(DROPS_ROOT) + os.sep) else None
            res["refused"].append({"path": o, "reason": ("확인 불가: " + bad) if bad else "정리 대상 루트의 항목이 아님"})
        elif i["verdict"] not in allowed:
            res["refused"].append({"path": o, "reason": f"{i['verdict']}: {i['reason']}"})
        else:
            try:
                if not dry:
                    remove(p)
                    LOG.parent.mkdir(parents=True, exist_ok=True)
                    with open(LOG, "a") as f:
                        f.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "path": p, "bytes": i["bytes"], "verdict": i["verdict"], "last_used": i["last_used"]}, ensure_ascii=False) + "\n")
                res["deleted"].append({"path": o, "bytes": i["bytes"]}); res["freed_bytes"] += i["bytes"]
            except OSError as e:
                res["refused"].append({"path": o, "reason": f"삭제 실패: {e}"})
    return res


def report(res, as_json, brief=False):
    if as_json and brief:  # 패널용: 항목 목록 대신 건수만, 거부는 앞 50개만
        out = {"dry_run": res["dry_run"], "deleted_count": len(res["deleted"]), "freed_bytes": res["freed_bytes"],
               "refused_count": len(res["refused"]), "refused": res["refused"][:50]}
        print(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    elif as_json:
        print(json.dumps(res, ensure_ascii=False, indent=1))
    else:
        tag = "삭제 예정" if res["dry_run"] else "삭제"
        print(f"{tag} {len(res['deleted'])}건, {human(res['freed_bytes'])}")
        for r in res["refused"]:
            print(f"  거부 {r['path']} — {r['reason']}")
    return 1 if res["refused"] and not res["deleted"] else 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for n in ("scan", "clean", "delete"):
        s = sub.add_parser(n)
        s.add_argument("--json", action="store_true")
        if n == "scan":
            s.add_argument("--category", choices=list(CATS), help="--top 과 함께: 이 분류만(keep 포함)")
            s.add_argument("--offset", type=int, default=0, help="--top 과 함께: 크기순으로 앞의 N개를 건너뜀")
            s.add_argument("--top", type=int, metavar="N", help="--json 과 함께: 요약 1줄 + 상위 N개 항목을 줄당 1개로(keep 제외)")
        if n != "scan":
            s.add_argument("--dry-run", action="store_true")
            s.add_argument("--brief", action="store_true", help="--json 과 함께: 삭제 항목 목록 대신 건수·용량만")
        if n == "delete":
            s.add_argument("paths", nargs="+")
    a = ap.parse_args(argv)
    if a.cmd == "scan":
        return cmd_scan(a)
    if a.cmd == "clean":
        res = delete([i["path"] for i in discover() if i["verdict"] == "safe"], {"safe"}, a.dry_run)
    else:
        res = delete(a.paths, {"safe", "ask"}, a.dry_run)
    return report(res, a.json, a.brief)


if __name__ == "__main__":
    sys.exit(main())
