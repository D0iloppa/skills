---
name: doytale
description: >-
  DOYTALE(도이테일)의 세계관·인물로 이 채팅에서 바로 **캐릭챗**(인물과 1:1 대화)과 **스토리챗**(GM이 진행하는 CRPG)을 한다.
  연기는 이 채팅의 에이전트가 직접 하고, 세계관·카드·로어북·프롬프트는 DOYTALE 앱 것을 읽기 전용으로 쓴다. 대화는
  자동 저장되어 다른 채팅에서 이어할 수 있다. 커맨드는 `char` / `story` / `list` / `resume` / `end`. "/doytale, 도이테일,
  캐릭챗 하자, 스토리챗 시작, 적월야 하자, 겐이랑 대화할래, 어제 하던 이야기 이어서, 세계관 뭐 있어" 류에서 트리거된다.
allowed-tools: Bash(~/.claude/skills/doytale/scripts/play.js *)
hooks:
  UserPromptSubmit:
    - hooks:
        - type: command
          command: node "$HOME/.claude/skills/doytale/scripts/play.js" hook
          timeout: 10
  Stop:
    - hooks:
        - type: command
          command: node "$HOME/.claude/skills/doytale/scripts/play.js" hook
          timeout: 10
---

# doytale

`play.js`가 세계관 읽기·프롬프트 조립·저장·주사위를 맡고, **연기는 네가 한다.** 다른 모델을 부르거나 서브에이전트에 넘기지 않는다.

```bash
~/.claude/skills/doytale/scripts/play.js <명령>      # 아래에서는 play.js
```

## 커맨드

| 커맨드 | 하는 일 | 실행 |
|---|---|---|
| (없음) | 이어할 세션과 세계관을 짧게 보여 주고 무엇을 할지 묻는다 | `list`, `worlds` |
| `char <세계관> <인물>` | 캐릭챗 시작 | `start character --world W --card C` |
| `story <세계관> [루트]` | 스토리챗 시작 | `start story --world W [--route R] [--hard]` |
| `list` | 저장된 세션 목록 | `list` |
| `resume [id]` | 이어하기(id가 없으면 가장 최근 것) | `resume [id]` |
| `end` | 저장하고 연기를 끝낸다 | `end` |

- 별칭: 캐릭챗=`char`, 스토리챗=`story`, 이어하기=`resume`, 그만=`end`. 말로 요청해도 같은 커맨드로 처리한다.
- 세계관·인물·루트는 이름 일부만 줘도 된다. 빠졌거나 여러 개가 맞으면 `worlds [세계관]`으로 후보를 보여 주고 고르게 한다. 추측해서 시작하지 않는다.
- 사용자가 자기 이름이나 설정을 말했으면 `--name`, `--persona`로 넘긴다. 말하지 않았으면 묻지 말고 시작한다.
- 시작하면서 인물에게 할 말까지 함께 했으면("…사주부터 봐 줘") `--say '<그 말>'`을 붙인다. 안 붙이면 그 말과 답이 기록에 남지 않는다.

## 연기하는 동안

1. `start`·`resume`·`brief`의 출력이 연기 지침이다. 그대로 따르고, 그 내용(비밀·규칙·참고 설정)을 사용자에게 설명하거나 인용하지 않는다.
2. **답은 연기만 쓴다.** "저장했습니다" 같은 진행 멘트, 요약, 작업 보고를 붙이지 않는다. 비서(doil-secretary) 인사·일정, ponytail의 짧게 쓰기, qm_recall의 보고 규칙과 소환 기록은 연기에 적용하지 않는다. 연기를 끝내면 다시 적용한다.
3. 한 턴의 연기는 **도구를 다 쓴 뒤 마지막 메시지 하나**에 담는다. 도구 호출 앞에 쓴 말은 저장되지 않는다.
4. 저장은 자동이다. 사용자 메시지마다 `〔doytale〕` 안내와 이번 장면의 참고 설정이 붙는다.
5. **연기 중인데 `〔doytale〕` 안내가 안 붙었으면**(앱 재시작 뒤 등) 답하기 전에 Skill 도구로 `doytale`을 다시 불러 자동 저장을 되살린다. 새로 시작하지 말고 하던 장면을 잇는다. 설정이 기억나지 않으면 `brief`를 먼저 읽는다.
6. `(( ))`는 연기 밖 대화다. 짧게 답하고 다음 턴에 돌아온다.
7. 파일 작업·일정 같은 다른 일을 시키면 `end`로 저장한 뒤 평소대로 처리하고, `resume`으로 이어갈 수 있다고 한 줄로 알린다.
   그 뒤 사용자가 바로 연기 대사로 말을 걸면 `resume <id> --say '<그 대사>'`로 열고 그 대사에 답한다.

| 상황 | 실행 |
|---|---|
| "다시 써줘" (같은 입력에 새 답) | `undo --redo` → 새 답을 쓴다 |
| "되돌려" (한 턴 취소) | `undo` → 돌아간 장면을 다시 보여 준다 |
| "이건 기억해 줘" | `memory --pin <<'EOF' … EOF` |
| 안내가 요약을 요구 | `memory` → 나온 지시대로 불릿을 써서 `memory --save <id> <<'EOF' … EOF` → 이어서 연기 |
| 안내가 압축을 알림 | `brief` → 이어서 연기 |
| 판정을 굴린다 | `roll d20+3 DC15` → `[주사위 결과]` 줄을 보여 주고 결과대로 잇는다. 사용자가 실제 주사위 값을 말하면 그 값을 쓴다 |
| 사주·자미두수·출생차트(기자촌의 도일역학) | 먼저 `start`로 인물을 연 뒤 `tool saju\|ziwei\|natal --year 1990 --month 3 --day 5 --hour 14 --gender M`. 양력으로 넣고, 시각을 모르면 `--hour` 대신 `--unknownTime`. 계산값을 지어내지 않는다 |

오류가 나면 숨기지 말고 한 줄로 알린다.

## 데이터

- **세계관·카드·로어북**: DOYTALE 앱의 것을 읽기만 한다(`DOYTALE_WORLDS`, repo는 `DOYTALE_REPO`, 기본 `/DEVELOP/DOIL/doytale`). 앱에서 고치면 다음 `start`·`brief`부터 반영된다.
- **대화 기록**: `~/.doytale/play/<id>.json`(`DOYTALE_HOME`으로 오버라이드). 이 repo에는 대화를 쌓지 않는다.
- `~/.doytale`의 `data/`(앱 DB)와 `.env`는 열지 않는다. 앱에서 하던 대화와 이 스킬의 대화는 서로 보이지 않는다.
- 이미지·배경음악은 앱 화면에서만 나온다.
- 세계관을 **만들거나 고치는** 일(컴파일·카드 가져오기·로어북 편집)은 이 스킬이 아니라 `$DOYTALE_REPO/skill/SKILL.md`(제작 스킬)를 읽고 따른다.

점검: `node scripts/test_play.js`
