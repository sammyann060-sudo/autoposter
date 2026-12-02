(() => {
  const platforms = [
    { id: 'instagram', name: 'Instagram', handle: '@studionorth.co', icon: '◎', logo: 'instagram-logo' },
    { id: 'x', name: 'X', handle: '@studio_north', icon: '𝕏', logo: 'x-logo' },
    { id: 'facebook', name: 'Facebook', handle: 'Studio North', icon: 'f', logo: 'facebook-logo' },
    { id: 'tiktok', name: 'TikTok', handle: '@studionorth', icon: '♪', logo: 'tiktok-logo' },
    { id: 'youtube', name: 'YouTube', handle: 'Studio North', icon: '▶', logo: 'youtube-logo' }
  ];

  const storeKey = 'omnipost-v1';
  const tokenKey = 'omnipost-token';
  const api = async (path, options = {}) => {
    const response = await fetch(`/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(localStorage.getItem(tokenKey) ? { Authorization: `Bearer ${localStorage.getItem(tokenKey)}` } : {}), ...(options.headers || {}) } });
    const payload = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error || 'The server could not complete that request.');
    return payload;
  };
  let data;
  try { data = JSON.parse(localStorage.getItem(storeKey) || 'null'); } catch { data = null; }
  data = data || { posts: [], connected: {}, activity: [] };
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const save = () => localStorage.setItem(storeKey, JSON.stringify(data));
  const platform = id => platforms.find(item => item.id === id) || platforms[0];
  const safe = value => String(value || '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const formatDate = value => new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const relativeDate = post => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const date = new Date(`${post.date}T00:00:00`);
    const diff = Math.round((date - today) / 86400000);
    if (diff === 0) return `Today, ${formatTime(post.time)}`;
    if (diff === 1) return `Tomorrow, ${formatTime(post.time)}`;
    return `${formatDate(post.date)}, ${formatTime(post.time)}`;
  };
  const formatTime = value => {
    const [hour, minute] = value.split(':').map(Number);
    const date = new Date(); date.setHours(hour, minute);
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  };
  const statusLabel = s => s.charAt(0).toUpperCase() + s.slice(1);
  let toastTimer;
  function toast(message) {
    const el = $('#toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }
  function navigate(view) {
    if (!$('#view-' + view)) view = 'overview';
    $$('.view').forEach(el => el.classList.toggle('active', el.id === 'view-' + view));
    $$('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === view));
    const nav = $(`.nav-item[data-view="${view}"]`);
    $('#crumb-current').textContent = nav ? nav.textContent.trim().replace(/\d+$/, '').trim() : ({ studio: 'Create post', calendar: 'Calendar', connections: 'Connections', library: 'Content library', analytics: 'Analytics', activity: 'Activity log' }[view] || 'Overview');
    location.hash = view === 'overview' ? 'overview' : view;
    if (view === 'calendar') renderCalendar();
    if (view === 'connections') renderConnections();
    if (view === 'library') renderLibrary();
    if (view === 'activity') renderActivity();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function renderQueue() {
    const upcoming = data.posts.filter(p => p.status === 'scheduled').sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
    $('#queue-count').textContent = upcoming.length;
    $('#nav-count').textContent = upcoming.length;
    $('#scheduled-stat').innerHTML = `${upcoming.length} <span class="stat-unit">posts</span>`;
    $('#queue-footer').textContent = `Showing ${Math.min(4, upcoming.length)} of ${upcoming.length} scheduled posts`;
    const tbody = $('#queue-body');
    if (!upcoming.length) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;height:80px;color:#999">No posts scheduled yet. Create your first post to get started.</td></tr>'; return; }
    tbody.innerHTML = upcoming.slice(0, 4).map(post => {
      const p = platform(post.platform);
      return `<tr><td><div class="post-cell"><span class="post-thumb ${post.art || 'thumb-purple'}">${safe(post.artLabel || 'POST')}</span><div><div class="post-title">${safe(post.title || post.copy || 'Untitled post')}</div><div class="post-subtitle">${post.mediaName ? 'Media attached' : 'Post'} · ${safe(post.platform)}</div></div></div></td><td><span class="table-platform"><span class="mini-network ${p.id}">${p.icon}</span>${p.name}</span></td><td>${relativeDate(post)}</td><td><span class="table-status">Scheduled</span></td><td><button class="row-menu" aria-label="Post options" data-post-menu="${post.id}">···</button></td></tr>`;
    }).join('');
  }
  function renderConnections() {
    const connected = data.remoteAccounts || [];
    $('#connection-grid').innerHTML = platforms.map(p => { const account = connected.find(a => a.platform === p.id); return `<article class="connection-card"><div class="platform-logo ${p.logo}">${p.icon}</div><div class="platform-details"><strong>${p.name}</strong><span>${account ? safe(account.account_name || account.platform_user_id) : 'Not connected'}</span></div>${account ? '<span class="connected-pill"><i></i>Connected</span><button class="connect-button" data-disconnect="' + account.id + '">Disconnect</button>' : '<button class="connect-button" data-connect="' + p.id + '">Connect account</button>'}</article>`; }).join('') + '<div class="connection-note">Sign in to OmniPost first, then connect each social account here. Each user authorizes their own account; access and refresh tokens are encrypted in the database and are never entered as environment variables. OmniPost login and dashboard work before any social account is connected. Posting requires a connected account, and provider approval, scopes, eligibility, and review are controlled by each platform.</div>';
  }
  function renderOverviewConnections() {
    const accounts = data.remoteAccounts || [];
    $('.platform-list').innerHTML = platforms.filter(p => ['instagram','x','facebook','tiktok'].includes(p.id)).map(p => {
      const account = accounts.find(a => a.platform === p.id);
      return `<div class="platform-row"><div class="platform-logo ${p.logo}">${p.icon}</div><div class="platform-details"><strong>${p.name}</strong><span>${account ? safe(account.account_name || account.platform_user_id) : 'Not connected'}</span></div>${account ? '<span class="connected-pill"><i></i>Connected</span>' : '<span class="connection-pending">Not connected</span>'}<span class="platform-menu">···</span></div>`;
    }).join('');
  }
  const now = new Date();
  let calendarMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  function renderCalendar() {
    const year = calendarMonth.getFullYear(), month = calendarMonth.getMonth();
    $('#calendar-title').textContent = calendarMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const grid = $('#calendar-grid');
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    let html = names.map(n => `<div class="calendar-day-name">${n}</div>`).join('');
    const first = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();
    const prevDays = new Date(year, month, 0).getDate();
    const cells = Math.ceil((first + days) / 7) * 7;
    for (let i = 0; i < cells; i++) {
      let day, m = month, y = year, dim = false;
      if (i < first) { day = prevDays - first + i + 1; dim = true; m--; if (m < 0) { m = 11; y--; } }
      else if (i >= first + days) { day = i - first - days + 1; dim = true; m++; if (m > 11) { m = 0; y++; } }
      else day = i - first + 1;
      const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const events = data.posts.filter(p => p.date === key && ['scheduled','published','failed'].includes(p.status)).map(p => [p.status === 'published' ? `✓ ${p.title || p.copy}` : p.status === 'failed' ? `! ${p.title || p.copy}` : p.title || p.copy, p.status === 'published' ? 'event-published' : p.status === 'failed' ? 'event-pink' : '']);
      html += `<div class="calendar-day ${dim ? 'dim' : ''} ${y === now.getFullYear() && m === now.getMonth() && day === now.getDate() ? 'today' : ''}" data-date="${key}"><span class="day-number">${day}</span>${events.slice(0, 2).map(([title, cls]) => `<div class="calendar-event ${cls}">${safe(title)}</div>`).join('')}</div>`;
    }
    grid.innerHTML = html;
  }
  function renderLibrary(filter = 'all', search = '') {
    const posts = (data.articles || []).filter(p => (filter === 'all' || (filter === 'scheduled' ? p.status === 'queued' : p.status === filter)) && `${p.title || ''} ${p.body_text || ''}`.toLowerCase().includes(search.toLowerCase()));
    const art = ['art-one', 'art-two', 'art-three', 'art-four'];
    $('#library-grid').innerHTML = posts.length ? posts.map((p, i) => `<article class="library-card"><div class="library-art ${art[i % art.length]}">${safe(p.title || 'OMNIPOST')}</div><div class="library-body"><strong>${safe(p.title || 'Untitled post')}</strong><p>${safe((p.body_text || '').slice(0, 110))}</p><div class="library-meta"><span>${formatDate((p.updated_at || p.created_at).slice(0,10))}</span><span class="table-status">${statusLabel(p.status)}</span></div></div></article>`).join('') : '<div class="panel" style="grid-column:1/-1;color:#999;font-size:11px">No posts match this view yet.</div>';
  }
  function renderActivity() {
    const entries = [...data.activity, ...data.posts.filter(p => p.status === 'published' || p.status === 'failed').map(p => ({ id:p.id,title: p.title, platform: p.platform, time: `${formatDate(p.date)} · ${formatTime(p.time)}`, status:p.status,errorLog:p.errorLog }))];
    $('#activity-list').innerHTML = entries.length ? entries.map(e => `<div class="activity-item"><span class="activity-icon ${e.status === 'failed' ? 'failed' : ''}">${e.status === 'failed' ? '!' : '✓'}</span><div class="activity-copy"><strong>${safe(e.title)}</strong><p>${e.status === 'published' ? 'Published to ' : e.status === 'failed' ? `${safe(e.errorLog || 'Publishing failed')} · ` : 'Scheduled for '}${platform(e.platform).name}</p></div>${e.status === 'failed' && e.id ? `<button class="retry-button" data-retry="${e.id}">Retry</button>` : ''}<span class="activity-time">${safe(e.time || 'Just now')}</span></div>`).join('') : '<div style="padding:25px;color:#999;font-size:10px">No activity yet.</div>';
  }
  async function refreshServerData() {
    const [accountResult, postResult, analyticsResult, articleResult] = await Promise.all([api('/accounts'), api('/posts'), api('/analytics/summary'), api('/articles')]);
    data.remoteAccounts = accountResult.accounts;
    data.posts = postResult.posts.map(post => ({ id: post.id, articleId: post.article_id, title: post.title || post.body_text?.slice(0, 50) || 'Untitled post', copy: post.body_text || '', platform: post.platform, date: new Date(post.scheduled_for).toISOString().slice(0, 10), time: new Date(post.scheduled_for).toTimeString().slice(0, 5), status: post.status === 'pending' || post.status === 'processing' ? 'scheduled' : post.status, errorLog: post.error_log, art: 'thumb-purple', artLabel: String(post.platform).toUpperCase() }));
    data.articles = articleResult.articles;
    renderQueue(); renderOverviewConnections();
    $('.stat-card:nth-child(1) .stat-value').innerHTML = `${analyticsResult.summary.published_posts} <span class="stat-unit">posts</span>`;
    $('.stat-card:nth-child(1) .stat-note').textContent = 'Published through OmniPost';
    $('.stat-card:nth-child(2) .stat-value').textContent = '—'; $('.stat-card:nth-child(2) .stat-note').textContent = 'Platform insights API not configured';
    $('.stat-card:nth-child(3) .stat-value').textContent = '—'; $('.stat-card:nth-child(3) .stat-note').textContent = 'Platform insights API not configured';
    $('.stat-card:nth-child(4) .stat-value').innerHTML = `${analyticsResult.summary.scheduled_posts} <span class="stat-unit">posts</span>`;
    $('.stat-card:nth-child(4) .stat-note').textContent = `Across ${new Set(accountResult.accounts.map(account=>account.platform)).size} connected platforms`;
    $('.status-dot').style.background=accountResult.accounts.length?'#46bd8e':'#b9bac2';
    $('.performance-panel .panel-header p').textContent = 'Connect platform insights to see reach and engagement.';
    $$('.analytics-stats .stat-value').forEach(el => { el.textContent = '—'; });
    $('.analytics-placeholder>p').textContent = 'Platform insights are not configured. Published and scheduled post totals are available in the overview.';
  }
  function showAuth(error = '') { $('#auth-backdrop').classList.remove('hidden'); $('#auth-error').textContent = error; }
  async function authenticate() {
    const registering = $('#auth-form').dataset.mode === 'register';
    $('#auth-submit').disabled = true; $('#auth-error').textContent = '';
    try {
      const response = await fetch(`/api/auth/${registering ? 'register' : 'login'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('#auth-email').value.trim(), password: $('#auth-password').value }) });
      const payload = await response.json(); if (!response.ok) throw new Error(payload.error || 'Unable to sign in.');
      localStorage.setItem(tokenKey, payload.token); $('#auth-backdrop').classList.add('hidden');
      $('.profile-info strong').textContent='OmniPost member';$('.profile-info small').textContent=payload.user.email;
      $('.page-heading h1').innerHTML=`Good morning <span class="wave">✳</span>`;
      await refreshServerData(); renderConnections(); toast(`Signed in as ${payload.user.email}.`);
    } catch (error) { $('#auth-error').textContent = error.message; }
    finally { $('#auth-submit').disabled = false; }
  }
  function setupEditor() {
    $('#platform-checks').innerHTML = platforms.map(p => `<label class="platform-check"><input type="checkbox" value="${p.id}"> <span class="mini-network ${p.id}">${p.icon}</span> ${p.name}</label>`).join('');
    const toggleTikTokOptions = () => { $('#tiktok-options').classList.toggle('visible', Boolean($('#platform-checks input[value="tiktok"]')?.checked)); };
    $('#platform-checks').addEventListener('change', toggleTikTokOptions); toggleTikTokOptions();
    const copy = $('#post-copy');
    copy.addEventListener('input', () => { $('#char-count').textContent = `${copy.value.length.toLocaleString()} / 2,200`; $('#preview-caption').textContent = copy.value || 'Your caption will appear here. Start writing to see your post come to life.'; });
    $('#post-title').addEventListener('input', e => { if (copy.value.trim()) $('#preview-caption').textContent = copy.value; else $('#preview-caption').textContent = e.target.value || 'Your caption will appear here. Start writing to see your post come to life.'; });
    $('#preview-platform').addEventListener('change', e => { $('#preview-handle').textContent = e.target.value === 'x' ? 'Post · Just now' : 'Sponsored · Original audio'; });
    const fileInput = $('#media-file');
    let selectedMedia = null;
    $('#media-upload').addEventListener('click', () => fileInput.click());
    $('#media-upload').addEventListener('dragover', e => { e.preventDefault(); $('#media-upload').style.borderColor = '#7568df'; });
    $('#media-upload').addEventListener('dragleave', () => { $('#media-upload').style.borderColor = ''; });
    $('#media-upload').addEventListener('drop', e => { e.preventDefault(); $('#media-upload').style.borderColor = ''; if (e.dataTransfer.files[0]) loadMedia(e.dataTransfer.files[0]); });
    fileInput.addEventListener('change', e => { if (e.target.files[0]) loadMedia(e.target.files[0]); });
    function loadMedia(file) {
      if (file.size > 20 * 1024 * 1024) return toast('Choose media under 20 MB.');
      selectedMedia = file;
      const url = URL.createObjectURL(file), isVideo = file.type.startsWith('video/');
      $('#media-preview').innerHTML = `<div class="media-preview">${isVideo ? `<video src="${url}"></video>` : `<img src="${url}" alt="">`}<span>${safe(file.name)}</span><button type="button" aria-label="Remove media">×</button></div>`;
      $('#preview-media').innerHTML = isVideo ? `<video src="${url}" muted controls></video>` : `<img src="${url}" alt="Post preview">`;
      $('#media-preview button').onclick = () => { $('#media-preview').innerHTML = ''; $('#preview-media').innerHTML = '<div class="preview-art"><span>STUDIO<br>NORTH</span><small>IDEAS IN MOTION</small><i>✳</i></div>'; fileInput.value = ''; selectedMedia = null; };
    }
    $('#schedule-post').addEventListener('click', async () => {
      const title = $('#post-title').value.trim(), text = copy.value.trim();
      const chosen = $$('#platform-checks input:checked').map(input => input.value);
      const date = $('#schedule-date').value, time = $('#schedule-time').value;
      if (!title && !text) return toast('Add a title or caption before scheduling.');
      if (!chosen.length) return toast('Choose at least one platform.');
      if (!date) return toast('Choose a date for your post.');
      if (!localStorage.getItem(tokenKey)) return toast('Sign in before scheduling a post.');
      if (selectedMedia && chosen.includes('x')) return toast('X media uploads are not supported yet. Remove the media or unselect X.');
      if (chosen.includes('youtube') && (!selectedMedia || !selectedMedia.type.startsWith('video/'))) return toast('YouTube requires a video.');
      if (chosen.includes('tiktok') && (!selectedMedia || !selectedMedia.type.startsWith('video/'))) return toast('TikTok currently requires a video.');
      if (chosen.includes('instagram') && !selectedMedia) return toast('Instagram requires an image or video.');
      if (chosen.includes('instagram') && selectedMedia?.type.startsWith('image/') && selectedMedia.type !== 'image/jpeg') return toast('Instagram image publishing requires a JPEG image.');
      if (chosen.includes('facebook') && selectedMedia?.type === 'image/webp') return toast('Facebook page publishing does not support WebP images.');
      if (chosen.includes('tiktok') && !$('#tiktok-privacy').value) return toast('Choose the audience for your TikTok post.');
      const accounts = data.remoteAccounts || [];
      const targets = chosen.map(id => accounts.find(account => account.platform === id)?.id).filter(Boolean);
      if (targets.length !== chosen.length) return toast('Connect each selected social account before scheduling.');
      try {
        let mediaUrls = [], mediaType = 'text';
        if (selectedMedia) {
          const signed = await api('/media/presign', { method: 'POST', body: JSON.stringify({ content_type: selectedMedia.type, size: selectedMedia.size }) });
          const upload = await fetch(signed.upload_url, { method: 'PUT', headers: { 'Content-Type': selectedMedia.type }, body: selectedMedia });
          if (!upload.ok) throw new Error(`Media upload failed (HTTP ${upload.status}).`);
          mediaUrls = [signed.public_url]; mediaType = selectedMedia.type.startsWith('video/') ? 'video' : 'image';
        }
        const platformOverrides = chosen.includes('tiktok') ? { tiktok: { privacy_level: $('#tiktok-privacy').value } } : {};
        const article = await api('/articles', { method: 'POST', body: JSON.stringify({ title: title || null, body_text: text || title, media_urls: mediaUrls, media_type: mediaType, platform_overrides: platformOverrides }) });
        await api('/posts', { method: 'POST', body: JSON.stringify({ article_id: article.article.id, targets, scheduled_for: new Date(`${date}T${time}:00`).toISOString() }) });
        await refreshServerData();
      } catch (error) { return toast(error.message); }
      data.activity.unshift({ title: `${title || 'New post'} scheduled`, platform: chosen[0], time: 'Just now', status: 'scheduled' });
      save(); renderQueue(); toast(`Post scheduled for ${chosen.length} platform${chosen.length > 1 ? 's' : ''}.`);
      $('#post-title').value = ''; copy.value = ''; $('#char-count').textContent = '0 / 2,200'; $('#preview-caption').textContent = 'Your caption will appear here. Start writing to see your post come to life.'; $('#media-preview').innerHTML = ''; fileInput.value = ''; selectedMedia = null; $('#tiktok-privacy').value = ''; toggleTikTokOptions();
    });
  }
  document.addEventListener('click', e => {
    if (e.target.closest('[data-logout]')) { localStorage.removeItem(tokenKey); data.posts=[];data.remoteAccounts=[];renderQueue();renderOverviewConnections();showAuth();return; }
    const nav = e.target.closest('[data-view]');
    if (nav) { e.preventDefault(); navigate(nav.dataset.view); return; }
    const create = e.target.closest('[data-create]'); if (create) { navigate('studio'); return; }
    const go = e.target.closest('[data-navigate]'); if (go) { navigate(go.dataset.navigate); return; }
    const connect = e.target.closest('[data-connect]'); if (connect) { api(`/oauth/${connect.dataset.connect}/start`, { method: 'POST', body: '{}' }).then(result => { location.href = result.authorization_url; }).catch(error => toast(error.message)); return; }
    const disconnect = e.target.closest('[data-disconnect]'); if (disconnect) { api(`/accounts/${disconnect.dataset.disconnect}`, { method: 'DELETE' }).then(refreshServerData).then(renderConnections).then(() => toast('Account disconnected.')).catch(error => toast(error.message)); return; }
    const menu = e.target.closest('[data-post-menu]'); if (menu) { api(`/posts/${menu.dataset.postMenu}/cancel`,{method:'POST',body:'{}'}).then(refreshServerData).then(()=>toast('Scheduled post cancelled.')).catch(error=>toast(error.message)); return; }
    const retry = e.target.closest('[data-retry]'); if (retry) { api(`/posts/${retry.dataset.retry}/retry`,{method:'POST',body:'{}'}).then(refreshServerData).then(()=>{renderActivity();toast('Post queued for retry.');}).catch(error=>toast(error.message)); return; }
    const tab = e.target.closest('[data-library-filter]'); if (tab) { $$('.library-tabs button').forEach(b => b.classList.toggle('selected', b === tab)); renderLibrary(tab.dataset.libraryFilter, $('#library-search').value); }
  });
  $('#library-search').addEventListener('input', e => renderLibrary($('.library-tabs .selected')?.dataset.libraryFilter || 'all', e.target.value));
  $('#prev-month').addEventListener('click', () => { calendarMonth.setMonth(calendarMonth.getMonth() - 1); renderCalendar(); });
  $('#next-month').addEventListener('click', () => { calendarMonth.setMonth(calendarMonth.getMonth() + 1); renderCalendar(); });
  $('#calendar-grid').addEventListener('click', e => { if (e.target.closest('.calendar-day')) { $('#schedule-date').value = e.target.closest('.calendar-day').dataset.date; navigate('studio'); } });
  $('#auth-form').addEventListener('submit', e => { e.preventDefault(); authenticate(); });
  $('#auth-toggle').addEventListener('click', () => {
    const form = $('#auth-form'), registering = form.dataset.mode !== 'register'; form.dataset.mode = registering ? 'register' : 'login';
    $('#auth-title').textContent = registering ? 'Create your account' : 'Sign in to OmniPost';
    $('#auth-subtitle').textContent = registering ? 'Your content will be stored in your own workspace.' : 'Your posts will be stored securely in your account.';
    $('#auth-submit').textContent = registering ? 'Create account' : 'Sign in';
    $('#auth-toggle').textContent = registering ? 'Already have an account? Sign in' : 'New to OmniPost? Create an account';
    $('#auth-error').textContent = '';
  });
  $('#auth-submit').textContent = 'Sign in';
  $('#dashboard-date').textContent = new Date().toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric'}).toUpperCase();
  $$('.page-footer').forEach(footer=>{footer.firstElementChild.textContent=`© ${new Date().getFullYear()} OmniPost`;});
  fetch('/api/health').then(response=>response.json()).then(health=>{const label=$('#service-status');if(label){label.textContent=health.status==='ok'?'API, database, and queue connected':`Service degraded · database ${health.database}, queue ${health.redis}`;label.previousElementSibling?.classList.toggle('live-dot',health.status==='ok');}}).catch(()=>{const label=$('#service-status');if(label)label.textContent='Service status unavailable';});
  const [initial, callbackParams] = location.hash.slice(1).split('?');
  renderQueue(); setupEditor();
  if (initial && $('#view-' + initial)) navigate(initial); else navigate('overview');
  if (localStorage.getItem(tokenKey)) {
    refreshServerData().then(() => { $('#auth-backdrop').classList.add('hidden'); renderConnections(); const params = new URLSearchParams(callbackParams || ''); if (params.has('connected')) toast(`${platform(params.get('connected')).name} connected.`); if(params.has('oauth_error'))toast(params.get('oauth_error')); }).catch(() => { localStorage.removeItem(tokenKey); showAuth('Please sign in again.'); });
  } else showAuth();
})();

