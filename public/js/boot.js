'use strict';

    (function injectFullscreenManifest() {
      try {
        const manifest = {
          name: '루미큐브클럽 온라인 게임',
          short_name: '루미큐브클럽',
          display: 'fullscreen',
          orientation: 'landscape',
          start_url: window.location.href,
          background_color: '#071b42',
          theme_color: '#071b42'
        };
        const link = document.createElement('link');
        link.rel = 'manifest';
        link.href = 'data:application/manifest+json;charset=utf-8,' + encodeURIComponent(JSON.stringify(manifest));
        document.head.appendChild(link);
      } catch (_e) {}
    })();

    // 카카오톡 인앱 브라우저에서도 링크 클릭 시 바로 카카오 간편로그인이 작동하도록 외부 강제 이동 비활성화
