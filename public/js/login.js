(() => {
  const form = document.getElementById('authForm');
  const errorEl = document.getElementById('formError');
  const submitBtn = document.getElementById('submitBtn');
  const tabs = document.querySelectorAll('[data-mode]');
  const next = new URLSearchParams(location.search).get('next');
  const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
  let mode = location.pathname.startsWith('/register') ? 'register' : 'login';

  function setMode(m) {
    mode = m;
    document.body.dataset.mode = m;
    tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.mode === m)));
    submitBtn.textContent = m === 'login' ? '로그인' : '가입하고 시작하기';
    form.password.autocomplete = m === 'login' ? 'current-password' : 'new-password';
    form.nickname.required = m === 'register';
    errorEl.textContent = '';
    history.replaceState(null, '', (m === 'login' ? '/login' : '/register') + location.search);
  }
  tabs.forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
  setMode(mode);

  fetch('/auth/me').then((r) => { if (r.ok) location.replace(safeNext); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';
    submitBtn.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      const res = await fetch(`/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || '잠시 후 다시 시도해 주세요.');
      location.replace(safeNext);
    } catch (err) {
      errorEl.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });
})();
