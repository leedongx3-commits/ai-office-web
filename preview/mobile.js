/*!
 * 390px 미리보기 틀 — 아이폰 기준 폭(기본 390px)에서 화면을 확인합니다.
 *   mobile.html                       → mock.html (로그인된 화면, 가짜 응답)
 *   mobile.html?src=../index.html     → 실제 로그인 게이트
 *   mobile.html?w=360&src=mock.html   → 다른 폭
 * 개발용 페이지입니다. 앱 동작에는 관여하지 않습니다.
 */
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var src = q.get('src') || 'mock.html';
  var width = Number(q.get('w')) || 390;
  if (width < 280) width = 280;
  if (width > 520) width = 520;

  var frame = document.getElementById('frame');
  var wrap = document.getElementById('wrap');
  var hud = document.getElementById('hud');

  frame.style.width = width + 'px';
  wrap.style.width = width + 'px';
  frame.src = src;
  hud.textContent = width + 'px · ' + src;

  frame.addEventListener('load', function () {
    try {
      var doc = frame.contentDocument;
      var w = doc.documentElement.clientWidth;
      var sw = doc.documentElement.scrollWidth;
      hud.textContent =
        width +
        'px · ' +
        src +
        ' · 스크롤 폭 ' +
        sw +
        'px ' +
        (sw > w ? '⚠️ 가로 넘침' : '✅ 넘침 없음');
    } catch (err) {
      hud.textContent = width + 'px · ' + src;
    }
  });
})();
