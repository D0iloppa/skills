#!/usr/bin/env python3
"""python3 test_tmp_clean.py — 가짜 루트(TMP_CLEAN_BASE)에서만 삭제를 시험한다. 실제 임시공간은 건드리지 않는다."""
import json, os, sqlite3, subprocess, sys, tempfile, time, unittest
from pathlib import Path

CLI = str(Path(__file__).with_name("tmp_clean.py"))
OLD = time.time() - 30 * 86400


def touch(p, age=OLD, data="x" * 100):
    p = Path(p); p.parent.mkdir(parents=True, exist_ok=True)
    if not p.exists() and not p.is_symlink():
        p.write_text(data)
    os.utime(p, (age, age), follow_symlinks=False)
    return p


def age_tree(p, age=OLD):
    for d, ds, fs in os.walk(p, topdown=False):
        for n in ds + fs:
            os.utime(os.path.join(d, n), (age, age), follow_symlinks=False)
    os.utime(p, (age, age), follow_symlinks=False)


class T(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory(); self.b = Path(self.td.name)
        self.home, self.tmp = self.b / "home", self.b / "tmp"
        self.cl = self.tmp / f"claude-{os.getuid()}"
        for d in (self.home / ".orca/drops", self.home / ".orca/agent-session-attachments", self.cl / "proj"):
            d.mkdir(parents=True)
        self.env = {**os.environ, "TMP_CLEAN_BASE": str(self.b)}

    def tearDown(self):
        self.td.cleanup()

    def run_cli(self, *a):
        r = subprocess.run([sys.executable, CLI, *a, "--json"], env=self.env, capture_output=True, text=True)
        return json.loads(r.stdout)

    def scan(self):
        return {i["path"]: i for i in self.run_cli("scan")["items"]}

    def scratch(self, sid, age=OLD, name="a.txt"):
        d = self.cl / "proj" / sid
        touch(d / "scratchpad" / name); age_tree(d, age)
        return d

    def db(self, claimed):
        c = sqlite3.connect(self.home / ".orca/agent-session-domain.db")
        c.execute("create table agent_session_attachment_claims(upload_id,session_id,claimed_at)")
        c.execute("create table agent_session_records(session_id,record_json)")
        for u in claimed:
            c.execute("insert into agent_session_attachment_claims values(?,?,0)", (u, "chat1"))
        c.commit(); c.close()

    def test_outside_root_refused(self):
        out = self.b / "outside"; touch(out / "f")
        for p in (out, out / "f", self.cl, self.home / ".orca/drops", str(self.cl / "proj/../../outside")):
            r = self.run_cli("delete", str(p))
            self.assertEqual(r["deleted"], [], p); self.assertEqual(len(r["refused"]), 1)
        self.assertTrue((out / "f").exists() and self.cl.exists())

    def test_symlink_target_preserved(self):
        keep = self.b / "precious"; touch(keep / "f")
        d = self.scratch("sess1-aaaaaaaa"); os.symlink(keep, d / "scratchpad/link")
        age_tree(d)
        link = self.tmp / "orca-paste-1-x.png"; os.symlink(keep / "f", link); os.utime(link, (OLD, OLD), follow_symlinks=False)
        r = self.run_cli("clean")
        self.assertEqual({x["path"] for x in r["deleted"]}, {str(d), str(link)})
        self.assertFalse(d.exists()); self.assertFalse(link.is_symlink())
        self.assertTrue((keep / "f").exists())

    def test_running_session_refused(self):
        d = self.scratch("11111111-aaaa")
        p = subprocess.Popen(["sleep", "30"], cwd=d / "scratchpad")
        try:
            self.assertEqual(self.scan()[str(d)]["verdict"], "keep")
            for c in (("clean",), ("delete", str(d))):
                self.assertEqual(self.run_cli(*c)["deleted"], [])
        finally:
            p.kill(); p.wait()
        self.assertTrue(d.exists())

    def test_drops_not_cleaned_and_recent_kept(self):
        drop = touch(self.home / ".orca/drops/dump.sql")
        recent = touch(self.tmp / "orca-paste-2-new.png", age=time.time())
        self.assertEqual(self.scan()[str(drop)]["verdict"], "ask")
        self.assertEqual(self.run_cli("clean")["deleted"], [])
        self.assertEqual(self.run_cli("delete", str(recent))["deleted"], [])
        self.assertTrue(drop.exists() and recent.exists())
        self.assertEqual(len(self.run_cli("delete", str(drop))["deleted"]), 1)  # 사람이 고르면 삭제
        self.assertFalse(drop.exists())

    def test_db_unreadable_attachments_ask(self):
        a = touch(self.home / ".orca/agent-session-attachments/up1/p.png"); age_tree(a.parent)
        it = self.scan()[str(a.parent)]
        self.assertEqual(it["verdict"], "ask")
        self.assertEqual(self.run_cli("clean")["deleted"], [])
        self.assertTrue(a.exists())

    def test_only_safe_deleted(self):
        att = self.home / ".orca/agent-session-attachments"
        for u in ("claimed", "free"):
            touch(att / u / "p.png"); age_tree(att / u)
        self.db(["claimed"])
        paste = touch(self.tmp / "orca-paste-3-old.png")
        test_res = touch(self.tmp / "vbl-test-AbC123/f"); age_tree(self.tmp / "vbl-test-AbC123")
        unknown = touch(self.tmp / "other-AbC123/f"); age_tree(self.tmp / "other-AbC123")
        sock = touch(self.tmp / "vbl-test-xx.sock")
        s_old = self.scratch("sess-old-bbbbbbbb"); s_doc = self.scratch("sess-doc-cccccccc", name="원고.hwpx")
        drop = touch(self.home / ".orca/drops/d.bin")
        dry = self.run_cli("clean", "--dry-run")
        self.assertTrue(dry["dry_run"] and s_old.exists())
        r = self.run_cli("clean")
        gone = {x["path"] for x in r["deleted"]}
        self.assertEqual(gone, {str(att / "free"), str(paste), str(self.tmp / "vbl-test-AbC123"), str(s_old)})
        for p in (att / "claimed", s_doc, drop, unknown.parent, sock):
            self.assertTrue(Path(p).exists(), p)
        self.assertEqual(self.scan()[str(s_doc)]["verdict"], "ask")
        log = [json.loads(l) for l in (self.home / ".local/state/tmp-clean.log").read_text().splitlines()]
        self.assertEqual({l["path"] for l in log}, gone)

    def test_running_session_old_children_ask(self):
        d = self.cl / "proj" / "run-sess-dddddddd"; sp = d / "scratchpad"
        for n, mb in (("big_old", 11), ("small_old", 1), ("open_big", 11), ("fresh_big", 11)):
            os.truncate(touch(sp / n / "f"), mb << 20)
            if n != "fresh_big":
                age_tree(sp / n)
        os.truncate(touch(sp / "loose.bin", age=OLD), 12 << 20)
        age_tree(d)
        os.utime(sp / "fresh_big", None)
        p = subprocess.Popen(["sleep", "30"], cwd=sp / "open_big")
        try:
            r = self.run_cli("scan"); it = {i["path"]: i for i in r["items"]}
            self.assertEqual(it[str(d)]["verdict"], "keep")
            kids = {k for k, v in it.items() if v.get("parent") == str(d)}
            self.assertEqual(kids, {str(sp / "big_old"), str(sp / "loose.bin")})
            self.assertTrue(all(it[k]["verdict"] == "ask" and "사용 중인 세션" in it[k]["reason"] for k in kids))
            cat = next(c for c in r["categories"] if c["id"] == "scratch")
            self.assertEqual(cat["bytes"], it[str(d)]["bytes"])  # 부모·자식 이중 합산 없음
            self.assertEqual(cat["ask_children"]["count"], 2)
            self.assertEqual(self.run_cli("clean")["deleted"], [])
            self.assertEqual(len(self.run_cli("delete", str(d))["refused"]), 1)
            self.assertEqual(len(self.run_cli("delete", str(sp / "open_big"))["refused"]), 1)
            self.assertEqual(len(self.run_cli("delete", str(sp / "big_old"))["deleted"]), 1)
        finally:
            p.kill(); p.wait()
        self.assertTrue(d.exists() and not (sp / "big_old").exists() and (sp / "loose.bin").exists())

    def test_young_small_items_ask_not_keep(self):
        three = time.time() - 3 * 86400
        paste = touch(self.tmp / "orca-paste-4-young.png", age=three)
        att = self.home / ".orca/agent-session-attachments/free2"; touch(att / "p.png", age=three); age_tree(att, three)
        self.db([])
        sc = self.scratch("young-sess-eeeeeeee", age=three)
        it = self.scan()
        for p in (paste, att, sc):
            self.assertEqual(it[str(p)]["verdict"], "ask", p)
        self.assertEqual(self.run_cli("clean")["deleted"], [])
        self.assertEqual(len(self.run_cli("delete", str(paste), str(att), str(sc))["deleted"]), 3)

    def test_drops_duplicates_marked(self):
        dr = self.home / ".orca/drops"
        a, b, c = (touch(dr / n, data="same" * 50) for n in ("a.tar.gz", "a.tar copy.gz", "a copy 2.gz"))
        other = touch(dr / "other.bin", data="diff" * 50)  # 크기 같고 내용 다름
        lone = touch(dr / "lone.bin", data="z")
        it = self.scan()
        self.assertEqual(set(it[str(a)]["duplicates"]), {str(b), str(c)})
        self.assertIn("내용이 같은 파일", it[str(a)]["reason"])
        self.assertTrue(all(it[str(p)]["verdict"] == "ask" for p in (a, b, c)))
        self.assertNotIn("duplicates", it[str(other)]); self.assertNotIn("duplicates", it[str(lone)])

    def test_attach_names_and_child_doc_reason(self):
        att = self.home / ".orca/agent-session-attachments/up1"
        for n in range(7):
            touch(att / f"파일 {n}.png")
        age_tree(att); self.db(["up1"])
        a = self.scan()[str(att)]
        self.assertEqual(a["names"][:2], ["파일 0.png", "파일 1.png"]); self.assertEqual(a["names"][-1], "…외 2개")
        d = self.cl / "proj" / "run-sess-eeeeeeee"; sp = d / "scratchpad"
        os.truncate(touch(sp / "pdfs" / "a.pdf", age=OLD), 11 << 20)
        os.truncate(touch(sp / "plain" / "a.bin", age=OLD), 11 << 20)
        age_tree(sp / "pdfs"); age_tree(sp / "plain"); age_tree(d)
        p = subprocess.Popen(["sleep", "30"], cwd=sp)  # 세션을 사용 중(keep)으로
        try:
            it = self.scan()
            self.assertIn("문서류", it[str(sp / "pdfs")]["reason"])
            self.assertNotIn("문서류", it[str(sp / "plain")]["reason"])
        finally:
            p.kill(); p.wait()

    # ---- drops 루트 심링크(DAS로 옮긴 경우) ----
    def link_drops(self, target):
        d = self.home / ".orca/drops"
        d.rmdir()
        d.symlink_to(target)
        return d

    def das_setup(self):
        """b/das/drops-home(허용된 실제 폴더) 와, 그것을 다른 이름으로 보이게 하는 b/devlink -> das."""
        real = self.b / "das/drops-home"; real.mkdir(parents=True)
        (self.b / "devlink").symlink_to(self.b / "das")
        return real, self.link_drops(self.b / "devlink/drops-home")

    def test_drops_symlink_allowed_scan_delete_three_names(self):
        real, root = self.das_setup()
        x, y, z = (touch(real / n, data="same" * 30) for n in ("x.bin", "y.bin", "z.bin"))
        keepme = touch(real / "keep.bin", data="k")
        it = self.scan()
        for n in ("x.bin", "y.bin", "z.bin", "keep.bin"):
            self.assertEqual(it[str(root / n)]["verdict"], "ask")
        self.assertIn("내용이 같은 파일", it[str(root / "x.bin")]["reason"])
        cats = {c["id"]: c for c in self.run_cli("scan")["categories"]}
        self.assertEqual(cats["drops"]["count"], 4); self.assertNotIn("unavailable", cats["drops"])
        self.assertEqual(self.run_cli("clean")["deleted"], [])  # drops 는 safe 가 아니다
        r = self.run_cli("delete", str(root / "x.bin"), str(self.b / "devlink/drops-home/y.bin"), str(real / "z.bin"))
        self.assertEqual(len(r["deleted"]), 3, r)
        for f in (x, y, z):
            self.assertFalse(f.exists())
        self.assertTrue(keepme.exists() and root.is_symlink() and real.is_dir())
        # 루트 자체·루트 밖으로 새는 경로는 거부
        r = self.run_cli("delete", str(root), str(root / "../../outside"), str(real))
        self.assertEqual(len(r["deleted"]), 0); self.assertTrue(keepme.exists() and real.is_dir())

    def test_drops_symlink_elsewhere_unavailable(self):
        other = self.b / "elsewhere"; other.mkdir(); f = touch(other / "f.bin")
        root = self.link_drops(other)
        touch(self.tmp / "orca-paste-1.png")
        out = subprocess.run([sys.executable, CLI, "scan"], env=self.env, capture_output=True, text=True).stdout
        self.assertIn("확인 불가", out)
        cats = {c["id"]: c for c in self.run_cli("scan")["categories"]}
        self.assertIn("허용된 위치가 아닌", cats["drops"]["unavailable"])
        self.assertEqual(cats["drops"]["count"], 0)
        self.assertEqual(cats["paste"]["count"], 1)  # 다른 분류는 정상
        r = self.run_cli("delete", str(root / "f.bin"), str(f))
        self.assertEqual(r["deleted"], []); self.assertTrue(f.exists())
        self.assertIn("확인 불가", r["refused"][0]["reason"])

    def test_drops_symlink_dangling_unavailable(self):
        self.link_drops(self.b / "das/drops-home")  # 허용 경로지만 대상이 없다(DAS 미연결)
        touch(self.tmp / "orca-paste-1.png")
        cats = {c["id"]: c for c in self.run_cli("scan")["categories"]}
        self.assertIn("DAS", cats["drops"]["unavailable"])
        self.assertEqual((cats["drops"]["count"], cats["paste"]["count"]), (0, 1))
        top = subprocess.run([sys.executable, CLI, "scan", "--json", "--top", "5", "--category", "drops"], env=self.env, capture_output=True, text=True).stdout
        self.assertIn("unavailable", top.splitlines()[0])

    def test_drops_open_by_any_name_is_keep(self):
        real, root = self.das_setup()
        a, b, c = (touch(real / n) for n in ("a.bin", "b.bin", "c.bin"))
        fa = open(real / "a.bin")
        procs = [
            subprocess.Popen(["sleep", "30"], stdin=fa),                      # fd: 실제 경로
            subprocess.Popen(["sh", "-c", "sleep 30", "x", str(self.b / "devlink/drops-home/b.bin")]),        # 명령줄: 링크 대상 표기
            subprocess.Popen(["sh", "-c", "sleep 30", "x", str(root / "c.bin")]),                             # 명령줄: ~/.orca/drops 표기
        ]
        try:
            time.sleep(0.3)
            it = self.scan()
            for n in ("a.bin", "b.bin", "c.bin"):
                self.assertEqual(it[str(root / n)]["verdict"], "keep", n)
            r = self.run_cli("delete", str(real / "a.bin"), str(root / "b.bin"))
            self.assertEqual(r["deleted"], []); self.assertTrue(a.exists() and b.exists())
        finally:
            for p in procs:
                p.kill(); p.wait()
            fa.close()

    def test_drops_inner_symlink_target_preserved(self):
        real, root = self.das_setup()
        outside = touch(self.b / "outside.bin", data="precious")
        os.symlink(outside, real / "lnk"); os.utime(real / "lnk", (OLD, OLD), follow_symlinks=False)
        sub = real / "dir"; sub.mkdir(); os.symlink(outside, sub / "inner"); age_tree(sub)
        r = self.run_cli("delete", str(root / "lnk"), str(root / "dir"))
        self.assertEqual(len(r["deleted"]), 2, r)
        self.assertEqual(outside.read_text(), "precious")

    def test_keep_attach_has_names(self):
        att = self.home / ".orca/agent-session-attachments/fresh1"
        touch(att / "방금.png", age=time.time())
        a = self.scan()[str(att)]
        self.assertEqual(a["verdict"], "keep"); self.assertEqual(a["names"], ["방금.png"])

    def test_brief_report(self):
        dr = self.home / ".orca/drops"
        f = touch(dr / "a.bin", data="x" * 10)
        r = subprocess.run([sys.executable, CLI, "delete", str(f), str(self.b / "nope"), "--json", "--brief"], env=self.env, capture_output=True, text=True)
        o = json.loads(r.stdout)
        self.assertEqual((o["deleted_count"], o["freed_bytes"], o["refused_count"]), (1, 10, 1))
        self.assertNotIn("deleted", o)
        self.assertFalse(f.exists())

    def test_scan_top_lines(self):
        dr = self.home / ".orca/drops"
        for n, d in (("big", "x" * 900), ("mid", "x" * 500), ("small", "x")):
            touch(dr / n, data=d)
        r = subprocess.run([sys.executable, CLI, "scan", "--json", "--top", "2"], env=self.env, capture_output=True, text=True)
        lines = [json.loads(l) for l in r.stdout.splitlines()]
        self.assertEqual(lines[0]["items"], 2)
        self.assertEqual(lines[0]["omitted"]["count"], 1)
        self.assertEqual([os.path.basename(i["path"]) for i in lines[1:]], ["big", "mid"])

    def test_scan_category_offset_includes_keep(self):
        for n in range(3):
            touch(self.tmp / f"orca-paste-{n}.png", data="x" * (100 * (n + 1)))
        touch(self.tmp / "orca-paste-new.png", age=time.time(), data="x" * 50)  # 24시간 내 → keep
        touch(self.home / ".orca/drops/d", data="z")

        def go(*a):
            r = subprocess.run([sys.executable, CLI, "scan", "--json", "--top", "2", *a], env=self.env, capture_output=True, text=True)
            return [json.loads(l) for l in r.stdout.splitlines()]
        p1 = go("--category", "paste")
        self.assertEqual((p1[0]["total"], p1[0]["offset"], p1[0]["omitted"]["count"]), (4, 0, 2))
        self.assertTrue(all(i["category"] == "paste" for i in p1[1:]))
        p2 = go("--category", "paste", "--offset", "2")
        self.assertEqual(p2[0]["omitted"]["count"], 0)
        self.assertEqual(sorted(i["verdict"] for i in p2[1:]), ["keep", "safe"])  # keep 이 이유와 함께 나온다
        self.assertTrue(all(i["reason"] for i in p2[1:]))
        self.assertEqual(go()[0]["total"], 4)  # 전체 보기: keep 제외(paste 3 + drops 1)


if __name__ == "__main__":
    unittest.main()
