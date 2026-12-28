'use strict';

window.RummiChallenge = (() => {
  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, tone = 'info') {
    if (window.RummiGame && typeof window.RummiGame.showToast === 'function') {
      window.RummiGame.showToast(msg, tone);
    } else {
      alert(msg);
    }
  }

  function formatWinnerDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const yy = String(d.getFullYear()).slice(-2);
    const mm = d.getMonth() + 1;
    const dd = d.getDate();
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `(${yy}년 ${mm}월 ${dd}일 ${hh}:${mi})`;
  }

  async function loadRecentWinners() {
    const box = document.getElementById('challengeRecentWinners');
    if (!box) return;
    try {
      const res = await fetch('/api/challenge/winners/recent');
      const data = await res.json();
      const list = data.winners || [];
      if (list.length === 0) {
        box.innerHTML = '<div class="text-center text-[11px] text-emerald-100/70 py-2">아직 첫 번째 4연승 주인공을 기다리고 있어요! 지금 도전해 보세요 ☕</div>';
        return;
      }
      box.innerHTML = list.slice(0, 5).map((w) => {
        const dtStr = formatWinnerDateTime(w.createdAt);
        return `
        <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950/55 border border-emerald-400/25 text-[11px]">
          <span class="font-extrabold text-amber-200 truncate">🏆 ${esc(w.playerName)}${dtStr ? ` <span class="text-[10px] text-sky-200/85 font-normal tabular-nums">${esc(dtStr)}</span>` : ''}</span>
          <span class="text-[10px] text-emerald-300 font-bold shrink-0">4연승 달성!</span>
        </div>
      `;
      }).join('');
    } catch (_err) {
      box.innerHTML = '';
    }
  }

  function updateChallengeActionUI() {
    const isMember = Boolean(window.RummiAuth && window.RummiAuth.isMember());
    const btnStart = document.getElementById('btnStartChallengeNow');
    const guestWarn = document.getElementById('challengeGuestWarning');
    if (guestWarn) guestWarn.classList.toggle('hidden', isMember);
    if (btnStart) {
      btnStart.textContent = isMember
        ? '🔥 지금 바로 4연승 챌린지 도전!'
        : '💬 카카오 로그인 후 도전하기';
    }
  }

  let standaloneWrap = null;

  function openModal() {
    const modal = document.getElementById('challengeModal');
    const chatLobby = document.getElementById('chatLobbyModal');
    const dock = document.getElementById('lobbyRightDock');
    if (!modal) return;
    updateChallengeActionUI();

    const inLobby = Boolean(chatLobby && !chatLobby.classList.contains('hidden'));
    if (inLobby) {
      if (standaloneWrap) {
        if (dock && modal.parentElement !== dock) dock.appendChild(modal);
        standaloneWrap.remove();
        standaloneWrap = null;
      }
      if (!modal.classList.contains('hidden')) {
        closeModal();
        return;
      }
      if (window.RummiLobbyPanels) window.RummiLobbyPanels.open('challengeModal');
      else modal.classList.remove('hidden');
    } else {
      // 로그인 화면(로비 입장 전)에서 연 경우에만 독립 오버레이로 표시
      if (!standaloneWrap) {
        standaloneWrap = document.createElement('div');
        standaloneWrap.className = 'fixed inset-0 z-[78] bg-slate-950/88 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4';
        document.body.appendChild(standaloneWrap);
      }
      modal.classList.remove('hidden', 'max-h-[50vh]', 'border-t', 'lg:border-t-0', 'lg:border-l');
      modal.classList.add('w-full', 'max-w-md', 'max-h-[90dvh]', 'rounded-2xl', 'border-2', 'shadow-2xl');
      standaloneWrap.appendChild(modal);
    }

    loadRecentWinners();
  }

  function closeModal() {
    const modal = document.getElementById('challengeModal');
    const dock = document.getElementById('lobbyRightDock');
    if (!modal) return;
    if (standaloneWrap) {
      modal.classList.remove('w-full', 'max-w-md', 'max-h-[90dvh]', 'rounded-2xl', 'border-2', 'shadow-2xl');
      modal.classList.add('max-h-[50vh]', 'border-t', 'lg:border-t-0', 'lg:border-l');
      if (dock) dock.appendChild(modal);
      standaloneWrap.remove();
      standaloneWrap = null;
    }
    if (window.RummiLobbyPanels) window.RummiLobbyPanels.close('challengeModal');
    else modal.classList.add('hidden');
  }

  /**
   * 게임 종료 모달 내부에 4연승 챌린지 진행상황 / 4연승 달성 시 스타벅스 사은품 신청 폼 렌더링
   */
  function renderGameOverChallengeBox(container, challengeData) {
    if (!container || !challengeData || !challengeData.active) return;

    const streak = Number(challengeData.streak || 0);
    const target = Number(challengeData.target || 4);
    const box = document.createElement('div');

    if (challengeData.completed && challengeData.claimToken) {
      const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
      const defaultPhone = member && member.phone ? member.phone : '';

      box.className = 'rounded-2xl bg-gradient-to-br from-emerald-950/90 via-teal-950/90 to-slate-950/90 border-2 border-emerald-400 p-4 space-y-3 text-center shadow-xl';
      box.innerHTML = `
        <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-400 text-slate-950 font-black text-xs">
          <span>☕</span><span>AI 4연승 챌린지 최종 우승!</span>
        </div>
        <div class="text-sm sm:text-base font-black text-amber-300 leading-snug">
          🎉 축하합니다! 스타벅스 커피 사은품 대상자입니다!
        </div>
        <p class="text-[11px] text-emerald-100/90 leading-relaxed">
          아래에 사은품을 받으실 <b>휴대폰 번호</b>를 입력해 주시면<br/>관리자(010-6526-9788)에게 우승 소식이 즉시 통보됩니다.
        </p>
        <div id="challengeClaimFormWrap" class="space-y-2">
          <input id="inputChallengeWinnerPhone" type="tel" inputmode="numeric" maxlength="11" value="${esc(defaultPhone)}" placeholder="휴대폰 번호 11자리 (예: 01012345678)" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950/85 border border-emerald-400/60 text-white font-black text-center tracking-wider text-sm outline-none focus:border-amber-300" />
          <button id="btnSubmitChallengeClaim" type="button" class="w-full py-2.5 rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 hover:from-amber-200 hover:to-amber-400 text-slate-950 font-black text-sm shadow-lg transition active:scale-[0.99]">
            ☕ 스타벅스 커피 사은품 신청하기
          </button>
        </div>
        <div id="challengeClaimDoneMsg" class="hidden p-3 rounded-xl bg-emerald-500/20 border border-emerald-300/60 text-emerald-200 font-black text-xs"></div>
      `;
      container.prepend(box);

      const phoneInp = box.querySelector('#inputChallengeWinnerPhone');
      if (phoneInp) {
        phoneInp.addEventListener('input', () => {
          phoneInp.value = phoneInp.value.replace(/[^0-9]/g, '').slice(0, 11);
        });
      }
      const btnSubmit = box.querySelector('#btnSubmitChallengeClaim');
      if (btnSubmit) {
        btnSubmit.addEventListener('click', async () => {
          const phone = (phoneInp?.value || '').replace(/[^0-9]/g, '');
          if (phone.length !== 11 || !phone.startsWith('01')) {
            toast('휴대폰 번호 11자리(010...)를 정확히 입력해 주세요.', 'error');
            return;
          }
          btnSubmit.disabled = true;
          btnSubmit.textContent = '우승 통보 전송 중...';
          try {
            const res = await fetch('/api/challenge/claim', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ claimToken: challengeData.claimToken, phone }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || '신청 처리에 실패했습니다.');
            box.querySelector('#challengeClaimFormWrap')?.classList.add('hidden');
            const doneEl = box.querySelector('#challengeClaimDoneMsg');
            if (doneEl) {
              doneEl.textContent = data.message || '🎉 우승 신청 및 관리자 통보가 완료되었습니다!';
              doneEl.classList.remove('hidden');
            }
            toast('☕ 스타벅스 사은품 신청 및 우승 통보 완료!', 'success');
          } catch (err) {
            btnSubmit.disabled = false;
            btnSubmit.textContent = '☕ 스타벅스 커피 사은품 신청하기';
            toast(err.message, 'error');
          }
        });
      }
      return;
    }

    // 1~3연승 진행 중 또는 패배(0연승 초기화)
    const dots = Array.from({ length: target }, (_, i) => (
      i < streak
        ? '<span class="px-2 py-0.5 rounded-full bg-emerald-400 text-slate-950 font-black text-[11px]">✓</span>'
        : '<span class="px-2 py-0.5 rounded-full bg-slate-900 border border-emerald-400/40 text-emerald-200/60 font-bold text-[11px]">' + (i + 1) + '</span>'
    )).join('');

    box.className = challengeData.wonThisSet
      ? 'rounded-xl bg-emerald-950/75 border border-emerald-400/60 px-3.5 py-2.5 text-center space-y-1.5'
      : 'rounded-xl bg-rose-950/65 border border-rose-400/50 px-3.5 py-2.5 text-center space-y-1.5';

    box.innerHTML = `
      <div class="text-xs font-black ${challengeData.wonThisSet ? 'text-emerald-300' : 'text-rose-200'}">
        ${challengeData.wonThisSet
          ? `☕ 4연승 챌린지 ${streak} / ${target}연승 달성! (${target - streak}승 남음)`
          : '😢 아쉽게 패배하여 연승이 초기화되었습니다. 다시 도전해 보세요!'}
      </div>
      <div class="flex items-center justify-center gap-1.5">${dots}</div>
      <div class="text-[10px] text-blue-100/80">아래 <b>[다시 하기]</b>를 누르면 바로 다음 판이 시작됩니다!</div>
    `;
    container.prepend(box);
  }

  let selectedChallengeStake = 100;

  function wireEvents() {
    document.getElementById('btnOpenChallengeFromAuth')?.addEventListener('click', openModal);
    document.getElementById('btnOpenChallengeFromLobby')?.addEventListener('click', openModal);
    document.getElementById('btnStarbucksBannerAuth')?.addEventListener('click', openModal);
    document.getElementById('btnStarbucksBannerLobby')?.addEventListener('click', openModal);
    document.getElementById('btnCloseChallengeModal')?.addEventListener('click', closeModal);

    document.querySelectorAll('.cstake-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedChallengeStake = parseInt(btn.dataset.cstake, 10) || 100;
        document.querySelectorAll('.cstake-opt').forEach((b) => {
          const active = parseInt(b.dataset.cstake, 10) === selectedChallengeStake;
          b.className = active
            ? 'cstake-opt py-1.5 rounded-lg font-bold text-[11px] border transition bg-yellow-400 border-yellow-200 text-slate-950 shadow'
            : 'cstake-opt py-1.5 rounded-lg font-bold text-[11px] border transition bg-emerald-950/90 border-emerald-700 text-emerald-200 hover:bg-emerald-900';
        });
      });
    });

    document.getElementById('btnStartChallengeNow')?.addEventListener('click', () => {
      const isMember = Boolean(window.RummiAuth && window.RummiAuth.isMember());
      if (!isMember) {
        closeModal();
        if (window.RummiGame && typeof window.RummiGame.returnToAuthScreen === 'function') {
          window.RummiGame.returnToAuthScreen();
        }
        if (window.RummiAuth && typeof window.RummiAuth.setAuthTab === 'function') {
          window.RummiAuth.setAuthTab('signup');
        }
        toast('4연승 챌린지는 로그인 후 참여할 수 있습니다!', 'info');
        return;
      }
      if (window.RummiGame && typeof window.RummiGame.startChallengeMode === 'function') {
        closeModal();
        window.RummiGame.startChallengeMode(selectedChallengeStake);
      }
    });
  }

  return {
    openModal,
    closeModal,
    renderGameOverChallengeBox,
    wireEvents,
  };
})();
