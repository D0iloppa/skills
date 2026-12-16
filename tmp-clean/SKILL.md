---
name: tmp-clean
description: 에이전트 임시공간(Orca 첨부·붙여넣기 이미지·drops, /tmp/claude-* 세션 scratchpad, 테스트 잔여물)을 확인하고 필요 없는 파일을 지워 용량을 확보한다. "임시용량 처리해줘", "임시파일 정리", "첨부파일 정리", "/tmp 용량", "임시공간 정리" 류에서 트리거된다. "보기만/얼마나 차지해" 요청이면 scan에서 멈춘다.
---

# tmp-clean

CLI: `python3 ~/.claude/skills/tmp-clean/scripts/tmp_clean.py <scan|clean|delete> [--json] [--dry-run]`
(`delete <경로>...` 는 경로를 직접 받는다.) 판정은 CLI가 한다: `safe` 묻지 않고 삭제 / `ask` 사람이 결정(7일 안 된 작은 항목, 채팅에 속한 첨부, 문서류, drops 포함) / `keep` 삭제 거부(실행 중·열림·24시간 내 변경 세 경우뿐).
사용 중인 세션(keep)의 scratchpad 안에서 3일 넘게 안 바뀐 10MB 이상 직계 항목은 `ask`로 따로 나온다(JSON `parent` 필드, 이유 "사용 중인 세션의 오래된 파일"). 세션 폴더 자체는 지워지지 않고 그 항목만 delete된다. 분류 합계에는 부모만 들어가고 자식은 `ask_children`에 따로 센다.
drops에서 내용이 같은 파일은 이유와 `duplicates`에 표시된다(판정은 ask).

## 흐름
1. `scan` 실행. 분류별 크기와 safe 용량을 확인한다. "보기만" 요청이면 여기서 결과를 보고하고 끝낸다.
2. `clean` 실행 — `safe`만 지운다(삭제 직전에 CLI가 재판정). 삭제 내역은 `~/.local/state/tmp-clean.log`에 남는다.
3. `scan --json`으로 `ask` 항목을 크기순 상위 10개 정도 짧은 표(크기·마지막 사용·경로·이유)로 보여주고, 무엇을 지울지 도일에게 묻는다. `~/.orca/drops`는 원본이 여기뿐일 수 있으니 항상 묻는다. 묻지 않은 `ask`는 지우지 않는다.
4. 고른 것만 `delete <경로>...`. CLI가 거부한 항목(`refused`)은 이유와 함께 알린다.
5. 한국어로 짧게 보고: 확보한 용량, 지운 건수, 남은 ask 합계.

## Orca 패널 (plugin/)
`plugin/` 은 메인 PC Orca의 오른쪽 패널 플러그인이다. worker가 host API(`terminal.create`/`terminal.read`)로 이 서버 워크스페이스에 터미널을 열어 CLI를 돌린다. 패널용 옵션: `scan --json --top N [--category paste|attach|drops|scratch|testres] [--offset K]`(요약 1줄 + 크기순 N개를 줄당 1개로. 분류를 고르면 keep 도 포함, 아니면 keep 제외. 요약에 total·offset·omitted), `clean|delete --json --brief`(건수·용량만).
설정 3개: `cliPath`(기본 `~/.claude/skills/tmp-clean/scripts/tmp_clean.py`), `workspacePath`(기본 `/DEVELOP`), `fakeRoot`(시험용 `TMP_CLEAN_BASE`, 평소엔 비움). 설치는 도일이 Orca에서 승인한다(`orca plugin dev load <plugin 폴더>`).

## drops 루트가 심링크일 때
`~/.orca/drops` 가 심링크면 실제 경로가 `/mnt/wsl/das/dev/.orca/drops-home` 과 정확히 같을 때만 따라간다(다른 곳이거나 DAS가 끊겨 대상이 없으면 0개가 아니라 `확인 불가`+이유, JSON 분류의 `unavailable`). 사용 중 판정과 `delete` 는 `~/.orca/drops/…`·링크 대상 표기·실제 경로를 모두 같은 항목으로 본다. 다른 분류의 루트와 폴더 안의 심링크는 따라가지 않는다.

## 주의
- 삭제는 되돌릴 수 없다. 의심스러우면 `--dry-run`으로 먼저 보여준다.
- 이 스킬은 CLI가 열거하는 항목만 지운다. 임의 경로를 `rm`으로 지우지 않는다.
- 시험 시 가짜 루트: `TMP_CLEAN_BASE=<dir>` (`<dir>/home`, `<dir>/tmp`). 테스트: `python3 scripts/test_tmp_clean.py`.
