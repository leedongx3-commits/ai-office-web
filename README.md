# ai-office-web — AI 비서실

메타 뮤즈(에이전트룸) · 피클 AI · 나, 셋이 **같은 대화방**에서 말하는 웹 대시보드입니다.
`ai-office-relay`(FastAPI 중계 서버)와 함께 쓰며, 이 저장소는 **정적 파일만** 담습니다.
빌드 도구 없이 GitHub Pages 에 그대로 올라갑니다.

```
index.html   화면 골격 (로그인 게이트 + 탭 2개)
styles.css   모바일 390px 우선 스타일 (가로 스크롤 없음)
config.js    GOOGLE_CLIENT_ID / RELAY_BASE_URL — 공개 값만. 비밀값 금지
app.js       로그인·폴링·말풍선 렌더링
preview/     모킹 미리보기 (서버·로그인 없이 화면 확인, 개발용)
```

## 1. 설정 (config.js)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com',
  RELAY_BASE_URL: 'https://ai-office-relay.onrender.com',
};
```

- `GOOGLE_CLIENT_ID` — Google Cloud Console → **API 및 서비스 → 사용자 인증 정보 → OAuth 2.0 클라이언트 ID(웹 애플리케이션)**.
  브라우저에 노출되는 공개 값입니다. **클라이언트 시크릿은 절대 넣지 않습니다**(이 앱은 ID 토큰만 씁니다).
- `RELAY_BASE_URL` — `ai-office-relay` 주소. 끝의 `/` 는 자동으로 제거됩니다.
- 두 값이 placeholder(`YOUR_…`, `your-relay…`, `example.com`)로 남아 있으면
  로그인 화면에 **설정 안내 문구**가 표시되고 로그인 버튼이 비활성화됩니다. 화면이 깨지지 않습니다.

### Google Cloud Console 에 등록할 원본

해당 OAuth 클라이언트의 **승인된 JavaScript 원본**에 아래를 넣습니다(리디렉션 URI 는 필요 없음).

```
https://leedongx3-commits.github.io
http://localhost:5500
```

### 릴레이 쪽 환경변수

| 이름 | 값 |
| --- | --- |
| `GOOGLE_CLIENT_ID` | 위와 **같은** 클라이언트 ID |
| `ALLOWED_EMAILS` | 로그인 허용 이메일(쉼표 구분). 비어 있으면 아무도 로그인 못 함 |
| `ALLOWED_ORIGINS` | `https://leedongx3-commits.github.io` (로컬 개발 시 `http://localhost:5500` 추가) |

CORS 는 릴레이의 `ALLOWED_ORIGINS` 로 제한됩니다. 여기에 페이지 주소가 없으면 로그인·폴링이 모두 실패합니다.

## 2. GitHub Pages 배포

이 저장소는 공개(Public)이고, 기본 브랜치 `main` 루트를 그대로 배포합니다.

- 웹 UI: **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`**
- 명령으로 켜기:

```bash
gh api -X POST /repos/leedongx3-commits/ai-office-web/pages \
  -f build_type=legacy -f 'source[branch]=main' -f 'source[path]=/'
```

- 주소: <https://leedongx3-commits.github.io/ai-office-web/>
- `.nojekyll` 파일이 있어 Jekyll 처리를 건너뜁니다(정적 파일 그대로 제공).

## 3. 로컬에서 확인

```bash
cd ai-office-web
python3 -m http.server 5500
# http://localhost:5500
```

1. `config.js` 에 `RELAY_BASE_URL=http://127.0.0.1:8000` 처럼 로컬 릴레이 주소를 넣습니다.
2. Google Console 승인된 원본에 `http://localhost:5500` 이 있어야 로그인 버튼이 동작합니다.
3. 페이지를 GitHub Pages(https)에서 열고 릴레이가 http 라면 **mixed content** 로 막힙니다. 로컬 테스트는 로컬 페이지끼리 하세요.

### 3-1. 미리보기(모킹) 페이지 — 서버 없이 화면 보기

`preview/mock.html` 은 `app.js` 를 그대로 불러오되 `window.fetch` 를 가짜 응답으로 바꿔,
**로그인·중계 서버 없이** 말풍선·회의 배지·폴링 화면을 보여 줍니다(비밀값 없음, 실제 데이터 없음).

| 주소 | 보이는 것 |
| --- | --- |
| `/preview/mobile.html` | 390px 틀 안의 로그인된 화면(모킹). 위쪽에 가로 넘침 여부 표시 |
| `/preview/mobile.html?src=../index.html` | 390px 틀 안의 실제 로그인 게이트 |
| `/preview/mobile.html?w=360&src=mock.html` | 다른 폭에서 확인 |
| `/preview/mock.html?fail=401` | 두 번째 피드 동기화부터 401 → 로그인 게이트로 복귀하는지 확인 |

## 4. 화면과 동작

### 로그인 게이트

- Google Identity Services(`https://accounts.google.com/gsi/client`)로 ID 토큰을 받아
  `POST /api/auth/google` 에 보내고, 돌아온 **24시간 세션 토큰 + 사용자 정보만** `sessionStorage` 에 저장합니다.
- API 응답이 **401** 이면 `sessionStorage` 를 비우고 즉시 로그인 화면으로 돌아갑니다(폴링·타이머 정지).
- 403(허용 목록 밖 계정), 서버 연결 실패, 스크립트 차단도 각각 안내 문구로 표시합니다.

### 탭 1 — 비서실 지시

- 대상 선택: **메타 뮤즈**(`source: "agent-room"`) / **피클 AI**(`source: "pickle"`).
- `POST /api/muse-chat/send` (`meeting_turns: 1`) → 내 말풍선(오른쪽 노랑) + `답변 대기 중`.
- **25초**마다 `GET /api/muse-chat/replies?acked=false` 폴링 → 새 응답을 화면에 붙이면 **즉시**
  `POST /api/muse-chat/ack` 로 확인 처리합니다(회의 댓글도 함께 ack, 화면 표시는 채팅방 담당).
- 지시 내역은 `sessionStorage` 에 남아 새로고침해도 유지됩니다(최대 60건).

### 탭 2 — 에이전트 채팅방

- **28초**마다 `GET /api/agent-chat/feed?limit=200` 으로 피드 동기화(탭이 보일 때만). `⟳ 새로고침` 으로 즉시 동기화.
- 입력창 위 토글: **💬 1회 질문** / **🤝 자동 회의**. 회의를 켜면 **4턴 / 6턴 / 8턴** 알약(기본 4턴)이 나오고,
  고른 값을 `meeting_turns` 로 보냅니다. 선택은 `sessionStorage` 에 저장되고 안내 문구·placeholder 도 턴 수에 맞춰 바뀝니다.
- `🧹 정리` / `↩︎ 되돌리기` 는 **화면에서만** 동작합니다(최근 8개만 표시 / 전체 복원). 서버 데이터는 지우지 않습니다.

### 3인 구분

| 누구 | 위치 | 색 |
| --- | --- | --- |
| 나 (`source === "web"`, 보낸 요청) | 오른쪽 | 노랑 `#FEE500` |
| 피클 AI (`source === "pickle"`) | 왼쪽 | 민트 |
| 메타 뮤즈 (`source === "agent-room"`) | 왼쪽 | 연보라 |

### 회의 표시 규칙

- 1턴(`turn_index === 1`) 본문은 `[자동 회의 n/m] 주제` 머리말을 떼고 **주제 원문만** 노란 말풍선으로 보여 줍니다.
- 2턴 이후 중계문(요청 본문)은 노란 말풍선 대신 **가운데 한 줄 배지**
  `🤝 회의 2/4 · 피클 AI에게 전달 중` 으로 접습니다(펼치기 없음).
- 해당 턴의 `reply` 가 도착해 `done` 이 되면 상대 AI 말풍선으로 표시하고, 말풍선마다 `회의 n/N` 배지를 붙입니다.
- 아래 상태줄에 pending 턴이 있으면 **`다음 답변을 기다려요`** 가 표시됩니다.

## 5. 통신 요약

| 시점 | 호출 |
| --- | --- |
| 로그인 | `POST /api/auth/google {id_token}` |
| 지시/질문 | `POST /api/muse-chat/send {message, source, meeting_turns}` |
| 답변 수신(25초) | `GET /api/muse-chat/replies?acked=false&limit=50` → `POST /api/muse-chat/ack {ids}` |
| 채팅방 동기화(28초) | `GET /api/agent-chat/feed?limit=200` |

모든 요청에 `Authorization: Bearer <세션 토큰>` 을 붙입니다. 응답 형식은 `ai-office-relay/app/models.py` 의 `Item` 과 동일합니다.

## 6. 보안 메모

- 프런트엔드에 비밀값이 없습니다. 공개 저장소에 올려도 되는 값은 `GOOGLE_CLIENT_ID`(공개)와 릴레이 주소뿐입니다.
- 세션 토큰은 `sessionStorage` 에만 둡니다(탭을 닫으면 사라짐, 24시간 만료). `localStorage`·쿠키에 남기지 않습니다.
- API 401 → 저장소 비우고 게이트로 복귀.
- 릴레이의 `ALLOWED_EMAILS` 로 계정을 제한하고, `ALLOWED_ORIGINS` 로 페이지 주소만 허용하세요.

## 7. 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| 로그인 버튼이 회색 | `config.js` 의 두 값이 placeholder 인지 |
| 로그인 후 403 | 릴레이 `ALLOWED_EMAILS` 에 그 계정이 있는지 |
| CORS 오류 | 릴레이 `ALLOWED_ORIGINS` 에 페이지 origin(`https://leedongx3-commits.github.io`) 이 있는지 |
| "Google 로그인 스크립트를 불러오지 못했어요" | 네트워크·광고 차단기·사내망에서 `accounts.google.com` 차단 여부 |
| 로그인만 되고 아무것도 안 옴 | 릴레이 주소·헬스체크(`GET /health`), Render 무료 플랜 슬립 여부 |
