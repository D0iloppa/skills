# skills

[Claude Code](https://claude.com/claude-code) 스킬 **집계 repo**. 각 스킬은 **독립 repo**이며
여기에 **서브모듈**로 장착된다. 개별 스킬만 따로 clone/설치할 수도, 이 repo로 한 번에 받을 수도 있다.

## 수록 스킬

| 스킬 | repo | 설명 |
|------|------|------|
| [`doil-research`](https://github.com/D0iloppa/doil-research) | `D0iloppa/doil-research` | 다중 출처 심층 리서치 오케스트레이션(Opus 계획·판단 / Sonnet 서브에이전트 크롤링), raw-first 수집, 순차·세션간 이어받기(핸드오프 md) |
| [`doil-bootstrap`](https://github.com/D0iloppa/doil-bootstrap) | `D0iloppa/doil-bootstrap` | Doness 보일러플레이트 기반 신규 프로젝트 부트스트랩 — ① 범용 코어(클론·아키결정·문서/카파시 init·격리 repo) + ② 배선 층(공개 템플릿 + private 오버레이 스크립트 주입) |
| [`doil-supervise`](https://github.com/D0iloppa/doil-supervise) | `D0iloppa/doil-supervise` | 직접 구현 대신 감독(supervisor)으로 오케스트레이션 — 요청 이해 → 표준용어 명명(terminology grounding) → 하위과업별 모델 라우팅(근거 제시) → 분석·구현 서브에이전트 위임 → 종합. 진행 중 제어(add/edit/stop/status) |
| [`ai-echo`](./ai-echo) | (로컬 폴더, 서브모듈 아님) | 개인 말투(idiolect) 프로파일링 → 이메일/카톡 답장 **초안** 생성. AI 대행 아님 — 항상 초안 제시, 최종 검토·발송은 사용자 |
| [`sun-sang`](https://github.com/D0iloppa/sun-sang) | `D0iloppa/sun-sang` | 탑다운+파인만 학습법 AI 튜터 — dJinn 지식트리(canonical 설명+rubric 영속화)를 근거로 사용자의 설명을 검증(grounded verify), verify_state 4상태 진척 관리, 학습 데이터는 `~/.sun-sang`에 귀속, Notion 미러링(옵션) |
| [`doil-secretary`](./doil-secretary) | (로컬 폴더, 서브모듈 아님) | 일정/기념일/루틴 관리 AI 비서 — dJinn 그래프 카탈로그(엣지=노드 JSON 필드)에 영속화, 자동 cron/push 알림 없이 풀(pull) 기반, 반복 규칙은 결정적 코드로 전개, 데이터는 `~/.doil-secretary`에 귀속, ai-echo/sun-sang/doil-research/doil-supervise로의 연계는 큐레이션(제안)만 |
| [`tmp-clean`](./tmp-clean) | (로컬 폴더, 서브모듈 아님) | 에이전트 임시공간(Orca 첨부·drops·붙여넣기, `/tmp/claude-*` scratchpad, 테스트 잔여물) 점검·정리 CLI — safe/ask/keep 판정, `--json` 출력 |
| [`doytale`](./doytale) | (로컬 폴더, 서브모듈 아님) | DOYTALE 세계관·인물로 채팅에서 바로 하는 캐릭챗·스토리챗 — 연기는 그 채팅의 에이전트가, 프롬프트 조립·저장·주사위는 스크립트가. 앱 데이터는 읽기 전용, 요청하면 장면 그림도 그림(앱의 그림 모드). 대화는 `~/.doytale/play`에 자동 저장되어 다른 채팅에서 이어하기 |

## 설치

```bash
git clone --recurse-submodules https://github.com/D0iloppa/skills.git
cd skills
./install.sh          # 각 스킬(서브모듈)을 <config>/skills/ 로 심볼릭 링크
```

`install.sh`는 서브모듈을 내려받은 뒤, `CLAUDE_CONFIG_DIR`(없으면 `~/.claude`)의 `skills/`에
`SKILL.md`가 있는 스킬 디렉토리를 각각 링크한다. (링크만 걸므로 서브모듈에서 편집하면 즉시 반영)

## 새 스킬 추가

스킬을 독립 repo로 만든 뒤 서브모듈로 장착한다.

```bash
git submodule add https://github.com/<owner>/<skill>.git <skill>
git commit -m "add <skill> submodule"
```

## 서브모듈 갱신 (스킬 최신화)

```bash
git submodule update --remote --merge        # 각 스킬 repo 최신 커밋으로
git commit -am "bump skills"
```
