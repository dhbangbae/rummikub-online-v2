# The Original Rummikub — Online Multiplayer + Tournament

2~4인 실시간 온라인 멀티플레이 루미큐브 웹 게임 + Firebase 회원(Solapi SMS 인증, 루미코인/레벨) + 토너먼트 관리 시스템입니다.

## 폴더 구조

```
├── package.json
├── server.js                      # 서버 진입점 (Express + Socket.IO)
├── .env.example                   # 환경변수 템플릿 (Firebase, Solapi, 관리자 비번)
├── src/
│   ├── config/constants.js        # 게임·코인·레벨·환경변수 상수
│   ├── services/
│   │   ├── firebase.js            # Firebase Admin Firestore 연동 (미설정 시 로컬 JSON 자동 폴백)
│   │   ├── solapi.js              # Solapi SMS 인증코드 발송·검증 및 단체 문자
│   │   └── authService.js         # 회원가입(중복 닉네임 방지)·로그인·루미코인/레벨 정산
│   ├── routes/
│   │   ├── authRoutes.js          # /api/auth/* (인증, 가입, 로그인, 랭킹)
│   │   └── tournamentRoutes.js    # /api/tournament/* (대회신청, 출석, 대진추첨, 결과보고, 순위, 관리자)
│   └── game/
│       ├── rules.js               # 루미큐브 규칙 검증 및 치트 방지
│       ├── aiEngine.js            # 고도화 AI 엔진
│       └── roomManager.js         # 로비, 방 관리, 턴 엔진, 게임 종료 시 코인/레벨 정산
└── public/
    ├── index.html                 # 메인 HTML (경량화)
    ├── css/style.css              # 스타일시트
    └── js/
        ├── boot.js                # 모바일/카톡 인앱 브라우저 처리
        ├── audio.js               # 효과음 엔진
        ├── auth.js                # 로그인·Solapi SMS 회원가입·게스트·코인/레벨·랭킹 UI
        ├── tournament.js          # 대회신청·출석·대진표·결과보고·순위표·관리자 UI
        └── game.js                # 게임 플레이 및 Socket.IO 동기화
```

## 주요 기능

- **회원가입 & 게스트 입장**: Solapi SMS 인증번호로 가입 (닉네임·전화번호 중복 방지, 비밀번호 scrypt 암호화 저장), 비회원 게스트 입장도 지원
- **루미코인 & 레벨 시스템**:
  - 가입 시 **Lv.1 / 루미코인 10,000개** 지급
  - 게임 종료 시 획득/손실 포인트만큼 루미코인 자동 증감 (**0 이하로 하락하지 않음**)
  - 20,000 이상 Lv.2, 30,000 이상 Lv.3... (1만 단위 레벨업, 코인이 하락해도 최고 도달 레벨 유지)
- **대회신청 & 토너먼트 관리**:
  - 회원 원클릭 신청 / 비회원 Solapi SMS 신청, 정원 초과 시 자동 예비 명단
  - 1라운드 랜덤 추첨, 2라운드 중복 대진 방지 추첨, 결승전 상위 4명 추첨, 자리 로테이션(G1~G4)
  - 참가자 결과 보고, 예선/결승 순위표, 관리자 승인/출석/스코어 수정/CSV 내보내기/단체 SMS/백업

## 로컬 실행 방법

```bash
npm install
cp .env.example .env   # 필요 시 Firebase / Solapi 값 입력 (미입력 시 로컬 JSON + 테스트 모드로 동작)
npm start
```

## Render 배포 및 환경변수 설정

Render Web Service의 **Environment → Environment Variables**에 아래 변수를 추가하세요:

| 변수명 | 설명 |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT_JSON` | 새 Firebase 프로젝트 → 프로젝트 설정 → 서비스 계정 → 새 비공개 키 생성(JSON) 전체 내용 |
| `SOLAPI_API_KEY` | Solapi API Key |
| `SOLAPI_API_SECRET` | Solapi API Secret |
| `SOLAPI_FROM_NUMBER` | Solapi 발신번호 (숫자만, 예: `01012345678`) |
| `AUTH_TOKEN_SECRET` | 로그인 토큰 서명용 긴 랜덤 문자열 |
| `TOURNAMENT_ADMIN_PASSWORD` | 토너먼트 관리자 비밀번호 (기본 `2368`) |
