/*!
 * mock-api — AI 비서실 화면 검증용 가짜 중계 서버 (개발/미리보기 전용)
 *
 * 실제 ai-office-relay 없이도 화면(말풍선·회의 배지·폴링)을 확인할 수 있게
 * window.fetch 를 가로채 relay 응답을 흉내 냅니다. 비밀값은 없습니다.
 *
 *   mock.html            기본 시나리오
 *   mock.html?fail=401   두 번째 피드 동기화부터 401 → 로그아웃 게이트 확인
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var failMode = params.get('fail') || '';

  // 검증용 호출 카운터 (preview/mobile.html 에서 읽어 확인합니다)
  window.__mockStats = { feed: 0, replies: 0, acks: [], sends: 0 };

  window.AI_OFFICE_CONFIG = {
    GOOGLE_CLIENT_ID: 'mock-client-000000.apps.googleusercontent.com',
    RELAY_BASE_URL: 'https://relay.mock'
  };

  try {
    sessionStorage.setItem(
      'ai-office.session',
      JSON.stringify({
        token: 'mock-session-token',
        expires_in: 86400,
        expires_at: Date.now() + 86400000,
        email: 'leedongx3@gmail.com',
        name: '바둘이',
        picture: ''
      })
    );
    sessionStorage.removeItem('ai-office.desk-thread');
    if (params.get('remember') !== '1') sessionStorage.removeItem('ai-office.room-mode');
  } catch (err) {
    /* 세션 저장이 막혀 있으면 로그인 게이트가 보입니다. */
  }

  var base = Date.now() - 46 * 60000;
  function at(minutes) {
    return new Date(base + minutes * 60000).toISOString();
  }

  var M4 = 'mock-meeting-4';
  var M6 = 'mock-meeting-6';
  var seq = 0;
  var feedCalls = 0;
  var deskDelivered = false;

  var items = [
    {
      id: 'm-single-1',
      message: '이번 주 공청회 자료 준비 상황 알려 줘',
      source: 'pickle',
      status: 'done',
      reply:
        '공청회 자료는 목차까지 확정됐고 예산표만 오늘 오후에 채우면 됩니다. 인쇄본 30부는 금요일 오전에 받기로 했어요.',
      created_at: at(0),
      replied_at: at(2),
      acked: true,
      meeting_id: null,
      topic: null,
      turn_index: 1,
      max_turns: 1,
      turns_left: 0
    },
    {
      id: 'm-single-2',
      message: '내일 아침 브리핑에 넣을 항목 정리해 줘',
      source: 'agent-room',
      status: 'done',
      reply:
        '1) 09:00 연금 교체 매매 체결 확인\n2) 11:00 메피스토 로퍼 배송 조회\n3) 오후 공청회 자료 인쇄본 수령',
      created_at: at(6),
      replied_at: at(8),
      acked: true,
      meeting_id: null,
      topic: null,
      turn_index: 1,
      max_turns: 1,
      turns_left: 0
    },
    {
      id: 'm4-t1',
      message: '[자동 회의 1/4] 신제품 출시 전략\n\n신제품 출시 전략 회의 시작해 줘.',
      source: 'agent-room',
      status: 'done',
      reply:
        '먼저 시장부터 정리하면 경쟁사 3곳이 3월에 유사 제품을 내놓습니다. 우리는 2월 말 사전 예약으로 포지션을 잡는 게 좋겠어요.',
      created_at: at(12),
      replied_at: at(15),
      acked: true,
      meeting_id: M4,
      topic: '신제품 출시 전략',
      turn_index: 1,
      max_turns: 4,
      turns_left: 3
    },
    {
      id: 'm4-t2',
      message:
        '[자동 회의 2/4] 신제품 출시 전략\n\n직전 답변(메타 뮤즈) 인용: "..."\n\n피클 AI에게 이어서 묻습니다.',
      source: 'pickle',
      status: 'done',
      reply:
        '피클 AI 의견: 사전 예약은 2월 20일 시작이 좋습니다. 기존 고객 1,200명에게 먼저 알리고 첫날 한정 구성으로 재고 30%를 묶어 두세요.',
      created_at: at(18),
      replied_at: at(21),
      acked: true,
      meeting_id: M4,
      topic: '신제품 출시 전략',
      turn_index: 2,
      max_turns: 4,
      turns_left: 2
    },
    {
      id: 'm4-t3',
      message:
        '[자동 회의 3/4] 신제품 출시 전략\n\n직전 답변(피클 AI) 인용: "..."\n\n메타 뮤즈에게 이어서 묻습니다.',
      source: 'agent-room',
      status: 'pending',
      reply: null,
      created_at: at(24),
      replied_at: null,
      acked: false,
      meeting_id: M4,
      topic: '신제품 출시 전략',
      turn_index: 3,
      max_turns: 4,
      turns_left: 1
    },
    {
      id: 'm6-t1',
      message: '[자동 회의 1/6] 12월 공청회 발표 자료\n\n12월 공청회 발표 자료 구성 잡아 줘.',
      source: 'agent-room',
      status: 'done',
      reply:
        '발표는 12분으로 잡고 1) 배경 2) 예산 집행 3) 향후 계획 순서로 구성하는 걸 권합니다. 슬라이드는 9장이 적당해요.',
      created_at: at(30),
      replied_at: at(33),
      acked: true,
      meeting_id: M6,
      topic: '12월 공청회 발표 자료',
      turn_index: 1,
      max_turns: 6,
      turns_left: 5
    },
    {
      id: 'm6-t2',
      message:
        '[자동 회의 2/6] 12월 공청회 발표 자료\n\n직전 답변(메타 뮤즈) 인용: "..."\n\n피클 AI에게 이어서 묻습니다.',
      source: 'pickle',
      status: 'done',
      reply:
        '피클 AI 의견: 9장 구성에 동의합니다. 3장에 예상 질문 5개를 넣어 두면 현장 대응이 편해요.',
      created_at: at(36),
      replied_at: at(39),
      acked: true,
      meeting_id: M6,
      topic: '12월 공청회 발표 자료',
      turn_index: 2,
      max_turns: 6,
      turns_left: 4
    }
  ];

  var deskReply = {
    id: 'm-desk-reply',
    message: '메피스토 로퍼 배송 상태 확인해 줘',
    source: 'pickle',
    status: 'done',
    reply: '출고 완료됐고 내일 오전 도착 예정이에요. 운송장은 LF스퀘어몰 주문 내역에서 확인할 수 있어요.',
    created_at: at(44),
    replied_at: at(45),
    acked: false,
    meeting_id: null,
    topic: null,
    turn_index: 1,
    max_turns: 1,
    turns_left: 0
  };

  function res(status, body) {
    return new Response(JSON.stringify(body), {
      status: status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  var realFetch = window.fetch ? window.fetch.bind(window) : null;

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    if (url.indexOf('relay.mock') === -1) {
      return realFetch ? realFetch(input, init) : Promise.reject(new Error('fetch unavailable'));
    }

    var path = url.replace('https://relay.mock', '');

    if (path.indexOf('/api/auth/google') === 0) {
      return Promise.resolve(
        res(200, {
          token: 'mock-session-token',
          expires_in: 86400,
          email: 'leedongx3@gmail.com',
          name: '바둘이',
          picture: null
        })
      );
    }

    if (path.indexOf('/api/agent-chat/feed') === 0) {
      feedCalls += 1;
      window.__mockStats.feed += 1;
      if (params.get('empty') === '1') return Promise.resolve(res(200, []));
      if (failMode === '401' && feedCalls > 1) {
        return Promise.resolve(res(401, { detail: 'Invalid or missing credentials' }));
      }
      return Promise.resolve(res(200, items.slice()));
    }

    if (path.indexOf('/api/muse-chat/replies') === 0) {
      window.__mockStats.replies += 1;
      if (params.get('empty') === '1') return Promise.resolve(res(200, []));
      if (failMode === '401') {
        return Promise.resolve(res(401, { detail: 'Invalid or missing credentials' }));
      }
      var out = [];
      if (!deskDelivered) {
        deskDelivered = true;
        out = [deskReply];
      }
      return Promise.resolve(res(200, out));
    }

    if (path.indexOf('/api/muse-chat/ack') === 0) {
      var ackBody = {};
      try {
        ackBody = JSON.parse((init && init.body) || '{}');
      } catch (err) {
        ackBody = {};
      }
      window.__mockStats.acks.push(ackBody.ids || []);
      return Promise.resolve(res(200, { ok: true, acked: ackBody.ids || [], not_found: [] }));
    }

    if (path.indexOf('/api/muse-chat/send') === 0) {
      var payload = {};
      try {
        payload = JSON.parse((init && init.body) || '{}');
      } catch (err) {
        payload = {};
      }
      var turns = Number(payload.meeting_turns) || 1;
      var meeting = turns >= 2;
      window.__mockStats.sends += 1;
      seq += 1;
      var id = 'mock-send-' + seq;
      var text = String(payload.message || '');
      var item = {
        id: id,
        message: meeting ? '[자동 회의 1/' + turns + '] ' + text + '\n\n' + text : text,
        source: meeting ? 'agent-room' : payload.source || 'web',
        status: 'pending',
        reply: null,
        created_at: new Date().toISOString(),
        replied_at: null,
        acked: false,
        meeting_id: meeting ? id : null,
        topic: meeting ? text : null,
        turn_index: 1,
        max_turns: meeting ? turns : 1,
        turns_left: meeting ? turns - 1 : 0
      };
      items.push(item);
      return Promise.resolve(res(200, item));
    }

    return Promise.resolve(res(404, { detail: 'mock: unknown path ' + method + ' ' + path }));
  };
})();
