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

    (function handleInAppAndFullscreenBanner() {
      const ua = navigator.userAgent || '';
      const isIOS = /iPhone|iPad|iPod/i.test(ua);
      const isAndroid = /Android/i.test(ua);
      const isKakao = /KAKAOTALK/i.test(ua);
      const isStandalone = Boolean(window.navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));

      if (isKakao) {
        const openExtUrl = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(window.location.href);
        try {
          if (!sessionStorage.getItem('rk_kakao_ext_tried')) {
            sessionStorage.setItem('rk_kakao_ext_tried', '1');
            window.location.href = openExtUrl;
          }
        } catch (_e) {}
      }

      window.addEventListener('DOMContentLoaded', () => {
        setTimeout(() => {
          if (document.hidden || isStandalone) return;
          const banner = document.getElementById('kakaoBrowserBanner');
          const bannerText = document.getElementById('kakaoBrowserBannerText');
          const btnOpen = document.getElementById('btnOpenExternalBrowser');
          const btnDismiss = document.getElementById('btnDismissKakaoBanner');
          if (!banner) return;

          const isInAppWebView = isKakao || /NAVER|Line|FBAN|FBAV|Instagram/i.test(ua) || (isIOS && (window.outerHeight - window.innerHeight > 95));
          if (!isInAppWebView) return;

          if (isIOS && !isKakao) {
            if (bannerText) {
              bannerText.innerHTML = '상단 주소창을 없애려면 우측 상단 <b>나침반(🧭)</b>으로 Safari를 열거나 <b>[공유 ⬆️ → 홈 화면에 추가]</b>로 전체화면 실행하세요!';
            }
            if (btnOpen) btnOpen.classList.add('hidden');
          }

          banner.classList.remove('hidden');
          banner.classList.add('flex');

          if (btnOpen) {
            btnOpen.addEventListener('click', () => {
              const curUrl = window.location.href;
              if (isKakao) {
                window.location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(curUrl);
              }
              if (isAndroid) {
                setTimeout(() => {
                  if (!document.hidden) {
                    const noScheme = curUrl.replace(/^https?:\/\//, '');
                    const scheme = window.location.protocol.replace(':', '') || 'https';
                    window.location.href = `intent://${noScheme}#Intent;scheme=${scheme};action=android.intent.action.VIEW;end`;
                  }
                }, 350);
              }
            });
          }
          if (btnDismiss) btnDismiss.addEventListener('click', () => { banner.classList.add('hidden'); banner.classList.remove('flex'); });
        }, 550);
      });
    })();
