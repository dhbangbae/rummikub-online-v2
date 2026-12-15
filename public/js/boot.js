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

    (function handleKakaoExternalRedirect() {
      const ua = navigator.userAgent || '';
      const isKakao = /KAKAOTALK/i.test(ua);
      if (isKakao) {
        const openExtUrl = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(window.location.href);
        try {
          if (!sessionStorage.getItem('rk_kakao_ext_tried')) {
            sessionStorage.setItem('rk_kakao_ext_tried', '1');
            window.location.href = openExtUrl;
          }
        } catch (_e) {}
      }
    })();
