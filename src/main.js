// ===== YT DUEL — Full Engine =====
import { initializeApp } from "firebase/app";
import { getAuth, signInWithRedirect, getRedirectResult, GoogleAuthProvider, onAuthStateChanged, signOut } from "firebase/auth";
import { getDatabase, ref, push, set, get, remove } from "firebase/database";

const firebaseConfig = {
  apiKey: "AIzaSyC4wbkceT_vAWdBpYs7KhBQxjgkiDvyG9c",
  authDomain: "red-empire-103d7.firebaseapp.com",
  databaseURL: "https://red-empire-103d7-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "red-empire-103d7",
  storageBucket: "red-empire-103d7.firebasestorage.app",
  messagingSenderId: "1002924043244",
  appId: "1:1002924043244:web:e76002c3dc8810017faec9",
  measurementId: "G-DPG3ZZ68G4"
};

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const database = getDatabase(firebaseApp);
const googleProvider = new GoogleAuthProvider();

// ===== STATE =====
const state = {
  gameMode: 'tournament',
  videos: [],       // { id, title, thumbnail, channel }
  results: [],
  user: null,
  savedTournaments: [],
  channelFilter: null, // null = show all

  // Tournament
  bracketSize: 8, bracket: [], currentRound: 0, currentMatch: 0,
  eliminationOrder: [], isAnimating: false,

  // Multi-choice
  mcGroupSize: 4, mcRounds: [], mcCurrentRound: 0,

  // Ranking
  rankGroupSize: 5,
  rankGroups: [],        // all groups of 5
  rankCurrentGroup: 0,
  rankCurrentPos: 0,
  rankGroupResults: [],  // results per group
  rankFinalVideos: [],   // top picks for final round
  rankOrder: [],
  rankPhase: 'groups',   // 'groups' | 'final'
};

// ===== UTILITIES =====

function extractVideoId(url) {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
    /^([a-zA-Z0-9_-]{11})$/,
  ];
  for (const p of patterns) { const m = url.trim().match(p); if (m) return m[1]; }
  return null;
}

async function fetchVideoInfo(videoId) {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`);
    if (!r.ok) throw new Error();
    const d = await r.json();
    return { id: videoId, title: d.title, thumbnail: `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`, channel: d.author_name || 'Inconnu' };
  } catch {
    return { id: videoId, title: `Vidéo ${videoId}`, thumbnail: `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`, channel: 'Inconnu' };
  }
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function getRoundName(total, round) {
  const r = total / Math.pow(2, round);
  if (r === 2) return '🏆 Grande Finale';
  if (r === 4) return '⚔️ Demi-finales';
  if (r === 8) return '🔥 Quarts de finale';
  if (r === 16) return '💥 Huitièmes';
  return `Round ${round + 1}`;
}

function showToast(msg, err = false) {
  const e = document.querySelector('.toast');
  if (e) e.remove();
  const t = document.createElement('div');
  t.className = `toast${err ? ' error' : ''}`;
  t.textContent = msg;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 500); }, 2500);
}

// ===== YOUTUBE SEARCH (via Vite server middleware) =====

async function searchYouTube(query) {
  try {
    const r = await fetch(`/api/yt-search?q=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`Server returned ${r.status}`);
    const data = await r.json();
    if (data.error) throw new Error(data.error);
    return (data || []).map(v => ({
      id: v.id || '',
      title: v.title || 'Sans titre',
      thumbnail: v.thumbnail || `https://img.youtube.com/vi/${v.id}/mqdefault.jpg`,
      channel: v.channel || 'Inconnu',
    })).filter(v => v.id);
  } catch (e) {
    console.error('Search error:', e);
    showToast('Erreur de recherche', true);
    return [];
  }
}

function renderSearchResults(results) {
  const el = document.getElementById('search-results');
  if (!results.length) {
    el.innerHTML = '<div class="search-empty">Aucun résultat. Essaie un autre terme ou colle directement une URL.</div>';
    return;
  }
  el.innerHTML = results.map((v, i) => `
    <div class="search-item" style="animation-delay:${i * 0.05}s">
      <img class="search-item-thumb" src="${v.thumbnail}" alt="" />
      <div class="search-item-info">
        <div class="search-item-title">${v.title}</div>
        <div class="search-item-channel">${v.channel}</div>
      </div>
      <button class="btn btn-accent btn-sm search-item-add" data-id="${v.id}" data-title="${v.title.replace(/"/g, '&quot;')}" data-channel="${v.channel.replace(/"/g, '&quot;')}">+ Ajouter</button>
    </div>`).join('');

  el.querySelectorAll('.search-item-add').forEach(btn => {
    btn.addEventListener('click', () => {
      const video = { id: btn.dataset.id, title: btn.dataset.title, thumbnail: `https://img.youtube.com/vi/${btn.dataset.id}/mqdefault.jpg`, channel: btn.dataset.channel };
      if (state.videos.some(v => v.id === video.id)) { showToast('Déjà ajoutée !', true); return; }
      state.videos.push(video);
      renderVideoList();
      btn.textContent = '✓';
      btn.disabled = true;
      showToast(`"${video.title}" ajoutée !`);
    });
  });
}

// ===== PLAYLIST IMPORT (YouTube + Spotify) =====

async function importPlaylist() {
  const input = document.getElementById('input-spotify');
  const url = input.value.trim();
  if (!url) { showToast('Colle un lien de playlist !', true); return; }

  const progress = document.getElementById('spotify-progress');
  const progressText = document.getElementById('spotify-progress-text');
  const progressBar = document.getElementById('spotify-progress-bar');
  const trackStatus = document.getElementById('spotify-track-status');
  const importBtn = document.getElementById('btn-spotify-import');

  progress.style.display = 'block';
  progressBar.style.width = '0%';
  trackStatus.innerHTML = '';
  importBtn.disabled = true;

  // Detect playlist type
  const isYouTube = url.includes('youtube.com') || url.includes('youtu.be');
  const isSpotify = url.includes('spotify.com/playlist/');

  if (!isYouTube && !isSpotify) {
    showToast('Lien non reconnu — utilise un lien YouTube ou Spotify', true);
    importBtn.disabled = false;
    progress.style.display = 'none';
    return;
  }

  try {
    if (isYouTube) {
      await importYouTubePlaylist(url, progressText, progressBar, trackStatus);
    } else {
      await importSpotifyTracks(url, progressText, progressBar, trackStatus);
    }
    input.value = '';
  } catch (err) {
    console.error('Playlist import error:', err);
    progressText.textContent = `❌ Erreur : ${err.message}`;
    showToast('Erreur d\'import', true);
  } finally {
    importBtn.disabled = false;
  }
}

async function importYouTubePlaylist(url, progressText, progressBar, trackStatus) {
  progressText.textContent = '📺 Récupération de la playlist YouTube...';

  // Extract list ID from URL
  const listMatch = url.match(/[?&]list=([a-zA-Z0-9_-]+)/);
  if (!listMatch) throw new Error('Impossible de trouver l\'ID de la playlist');

  const res = await fetch(`/api/yt-playlist?list=${encodeURIComponent(listMatch[1])}`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Erreur ${res.status}`);
  }
  const videos = await res.json();
  if (!videos.length) throw new Error('Playlist vide ou privée');

  progressText.textContent = `📺 ${videos.length} vidéos trouvées — ajout en cours...`;
  let added = 0;
  let skipped = 0;

  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    const pct = Math.round(((i + 1) / videos.length) * 100);
    progressBar.style.width = `${pct}%`;

    if (state.videos.some(existing => existing.id === v.id)) {
      skipped++;
      trackStatus.innerHTML += `<div class="spotify-track-skip">⏭ ${v.title} (déjà ajoutée)</div>`;
    } else {
      state.videos.push({
        id: v.id,
        title: v.title,
        thumbnail: v.thumbnail || `https://img.youtube.com/vi/${v.id}/mqdefault.jpg`,
        channel: v.channel || 'Inconnu',
      });
      added++;
      trackStatus.innerHTML += `<div class="spotify-track-ok">✅ ${v.title}</div>`;
    }
    trackStatus.scrollTop = trackStatus.scrollHeight;
  }

  renderVideoList();
  renderChannelFilter();
  progressText.textContent = `✅ Terminé ! ${added} vidéos ajoutées${skipped > 0 ? `, ${skipped} déjà présentes` : ''}`;
  showToast(`${added} vidéos importées depuis YouTube ! 🎉`);
}

async function importSpotifyTracks(url, progressText, progressBar, trackStatus) {
  progressText.textContent = '🎵 Récupération de la playlist Spotify...';

  const res = await fetch(`/api/spotify-playlist?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Erreur ${res.status}`);
  }
  const tracks = await res.json();
  if (!tracks.length) throw new Error('Playlist vide ou inaccessible');

  progressText.textContent = `🔍 ${tracks.length} morceaux trouvés — recherche YouTube en cours...`;
  let added = 0;
  let failed = 0;

  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    const query = `${track.artist} - ${track.title}`;
    const pct = Math.round(((i + 1) / tracks.length) * 100);
    progressBar.style.width = `${pct}%`;
    progressText.textContent = `🔍 ${i + 1}/${tracks.length} — ${query}`;

    try {
      const results = await searchYouTube(query);
      if (results.length > 0) {
        const best = results[0];
        if (!state.videos.some(v => v.id === best.id)) {
          state.videos.push({
            id: best.id,
            title: best.title,
            thumbnail: best.thumbnail || `https://img.youtube.com/vi/${best.id}/mqdefault.jpg`,
            channel: best.channel || track.artist || 'Inconnu',
          });
          added++;
          trackStatus.innerHTML += `<div class="spotify-track-ok">✅ ${track.artist} - ${track.title}</div>`;
        } else {
          trackStatus.innerHTML += `<div class="spotify-track-skip">⏭ ${track.title} (déjà ajoutée)</div>`;
        }
      } else {
        failed++;
        trackStatus.innerHTML += `<div class="spotify-track-fail">❌ ${track.title} (introuvable sur YT)</div>`;
      }
    } catch {
      failed++;
      trackStatus.innerHTML += `<div class="spotify-track-fail">❌ ${track.title} (erreur)</div>`;
    }

    trackStatus.scrollTop = trackStatus.scrollHeight;
    if (i < tracks.length - 1) await new Promise(r => setTimeout(r, 500));
  }

  renderVideoList();
  renderChannelFilter();
  progressText.textContent = `✅ Terminé ! ${added} vidéos ajoutées${failed > 0 ? `, ${failed} non trouvées` : ''}`;
  showToast(`${added} vidéos importées depuis Spotify ! 🎉`);
}

// ===== AUTH =====

function updateAuthUI() {
  const el = document.getElementById('auth-section');
  if (state.user) {
    el.innerHTML = `<div class="auth-logged-in">
      <img class="auth-avatar" src="${state.user.photoURL || ''}" referrerpolicy="no-referrer" />
      <span class="auth-name">${state.user.displayName || 'User'}</span>
      <button id="btn-my-tournaments" class="btn btn-accent btn-sm">📂 Sauvegardes</button>
      <button id="btn-logout" class="btn btn-accent btn-sm">Déco</button>
    </div>`;
    document.getElementById('btn-logout').addEventListener('click', () => signOut(auth));
    document.getElementById('btn-my-tournaments').addEventListener('click', () => { showScreen('my-tournaments'); loadMyTournaments(); });
    // Show preset buttons
    document.getElementById('btn-save-preset').style.display = '';
    document.getElementById('btn-load-preset').style.display = '';
  } else {
    el.innerHTML = `<button id="btn-login" class="btn btn-accent btn-sm">🔑 Connexion Google</button>`;
    document.getElementById('btn-login').addEventListener('click', () => signInWithRedirect(auth, googleProvider));
    document.getElementById('btn-save-preset').style.display = 'none';
    document.getElementById('btn-load-preset').style.display = 'none';
  }
}

// ===== PRESETS (save/load video lists) =====

async function savePreset() {
  if (!state.user || !state.videos.length) { showToast('Ajoute des vidéos d\'abord !', true); return; }
  const name = prompt('Nom de la liste :');
  if (!name) return;
  try {
    const r = ref(database, 'ytduel/presets');
    await set(push(r), {
      userId: state.user.uid,
      name,
      videos: state.videos.map(v => ({ id: v.id, title: v.title, thumbnail: v.thumbnail, channel: v.channel || 'Inconnu' })),
      createdAt: Date.now(),
    });
    showToast('Liste sauvegardée ! 💾');
  } catch (e) { showToast('Erreur', true); console.error(e); }
}

async function loadPresets() {
  if (!state.user) return;
  const el = document.getElementById('preset-list');
  el.style.display = 'block';
  el.innerHTML = '<div class="loading-text">Chargement...</div>';
  try {
    const snap = await get(ref(database, 'ytduel/presets'));
    const presets = [];
    if (snap.exists()) {
      Object.entries(snap.val()).forEach(([k, v]) => {
        if (v.userId === state.user.uid) presets.push({ key: k, ...v });
      });
      presets.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }
    if (!presets.length) { el.innerHTML = '<div class="empty-text">Aucune liste sauvegardée.</div>'; return; }
    el.innerHTML = presets.map((p, i) => `
      <div class="preset-item" style="animation-delay:${i * 0.06}s">
        <div class="preset-info">
          <strong>${p.name}</strong>
          <span class="preset-meta">${p.videos?.length || 0} vidéos</span>
        </div>
        <div class="preset-actions">
          <button class="btn btn-accent btn-sm btn-load-this" data-index="${i}">📂 Charger</button>
          <button class="btn btn-danger btn-sm btn-delete-preset" data-key="${p.key}">🗑</button>
        </div>
      </div>`).join('');

    el.querySelectorAll('.btn-load-this').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = presets[parseInt(btn.dataset.index)];
        state.videos = p.videos.map(v => ({ ...v }));
        renderVideoList();
        renderChannelFilter();
        el.style.display = 'none';
        showToast(`"${p.name}" chargée !`);
      });
    });
    el.querySelectorAll('.btn-delete-preset').forEach(btn => {
      btn.addEventListener('click', async () => {
        await remove(ref(database, `ytduel/presets/${btn.dataset.key}`));
        showToast('Supprimée');
        loadPresets();
      });
    });
  } catch (e) { el.innerHTML = '<div class="empty-text">Erreur</div>'; console.error(e); }
}

// ===== FIREBASE SAVE RESULTS =====

async function saveTournament() {
  if (!state.user) { showToast('Connecte-toi !', true); return; }
  try {
    await set(push(ref(database, 'ytduel/tournaments')), {
      userId: state.user.uid, userName: state.user.displayName || 'Anonyme',
      gameMode: state.gameMode,
      videos: state.videos.map(v => ({ id: v.id, title: v.title, thumbnail: v.thumbnail, channel: v.channel || '' })),
      results: state.results.map(v => ({ id: v.id, title: v.title, thumbnail: v.thumbnail, channel: v.channel || '' })),
      bracketSize: state.bracketSize, createdAt: Date.now(),
    });
    showToast('Sauvegardé ! 💾');
  } catch (e) { showToast('Erreur', true); console.error(e); }
}

async function loadMyTournaments() {
  if (!state.user) return;
  const el = document.getElementById('tournaments-list');
  el.innerHTML = '<div class="loading-text">Chargement...</div>';
  try {
    const snap = await get(ref(database, 'ytduel/tournaments'));
    state.savedTournaments = [];
    if (snap.exists()) {
      Object.entries(snap.val()).forEach(([k, v]) => {
        if (v.userId === state.user.uid) state.savedTournaments.push({ firebaseKey: k, ...v });
      });
      state.savedTournaments.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }
    renderMyTournaments();
  } catch (e) { el.innerHTML = '<div class="loading-text">Erreur</div>'; console.error(e); }
}

function renderMyTournaments() {
  const el = document.getElementById('tournaments-list');
  if (!state.savedTournaments.length) { el.innerHTML = '<div class="empty-text">Aucune sauvegarde.</div>'; return; }
  const labels = { tournament: '⚔️ Tournoi', multichoice: '🎯 Choix Multiple', ranking: '📊 Classement' };
  el.innerHTML = state.savedTournaments.map((t, i) => {
    const c = t.results?.[0];
    const d = t.createdAt ? new Date(t.createdAt).toLocaleDateString('fr-FR') : '—';
    return `<div class="tournament-card" style="animation-delay:${i * 0.08}s">
      <div class="tournament-card-header">
        <div class="tournament-card-champion">
          ${c ? `<img src="${c.thumbnail}" class="tournament-card-thumb" />` : ''}
          <div><div class="tournament-card-winner-label">${labels[t.gameMode] || '⚔️'} — 🏆 ${c?.title || '?'}</div>
          <div class="tournament-card-meta-inline">${t.videos?.length || '?'} vidéos · ${d}</div></div>
        </div>
      </div>
      <div class="tournament-card-actions">
        <button class="btn btn-accent btn-sm btn-reload" data-index="${i}">🔄 Rejouer</button>
        <button class="btn btn-danger btn-sm btn-delete" data-key="${t.firebaseKey}">🗑</button>
      </div>
    </div>`;
  }).join('');

  el.querySelectorAll('.btn-reload').forEach(b => b.addEventListener('click', () => {
    const t = state.savedTournaments[parseInt(b.dataset.index)];
    state.videos = t.videos.map(v => ({ ...v }));
    state.gameMode = t.gameMode || 'tournament';
    state.bracketSize = t.bracketSize || 8;
    launchGame();
  }));
  el.querySelectorAll('.btn-delete').forEach(b => b.addEventListener('click', async () => {
    await remove(ref(database, `ytduel/tournaments/${b.dataset.key}`));
    showToast('Supprimé'); loadMyTournaments();
  }));
}

// ===== SCREEN NAV =====
function showScreen(name) {
  stopWinnerVideo();
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const s = document.getElementById(`screen-${name}`);
  if (s) { s.classList.add('active'); s.style.animation = 'none'; s.offsetHeight; s.style.animation = ''; }
}
function stopWinnerVideo() {
  const e = document.getElementById('winner-video-embed');
  if (e) { e.innerHTML = ''; e.classList.remove('stopped'); }
}

// ===== CHANNEL FILTER =====

function getChannels() {
  const ch = {};
  state.videos.forEach(v => { const c = v.channel || 'Inconnu'; ch[c] = (ch[c] || 0) + 1; });
  return Object.entries(ch).sort((a, b) => b[1] - a[1]);
}

function renderChannelFilter() {
  const el = document.getElementById('channel-filter');
  const channels = getChannels();
  if (channels.length <= 1) { el.innerHTML = ''; return; }

  el.innerHTML = `<div class="channel-chips">
    <button class="channel-chip ${!state.channelFilter ? 'active' : ''}" data-channel="">Tous</button>
    ${channels.map(([name, count]) => `<button class="channel-chip ${state.channelFilter === name ? 'active' : ''}" data-channel="${name}">${name} (${count})</button>`).join('')}
  </div>`;

  el.querySelectorAll('.channel-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      state.channelFilter = btn.dataset.channel || null;
      renderChannelFilter();
      renderVideoList();
    });
  });
}

// ===== VIDEO MANAGEMENT =====

function getMinVideos() {
  if (state.gameMode === 'ranking') return 5;
  if (state.gameMode === 'multichoice') return state.mcGroupSize;
  return state.bracketSize;
}

function getFilteredVideos() {
  if (!state.channelFilter) return state.videos;
  return state.videos.filter(v => (v.channel || 'Inconnu') === state.channelFilter);
}

function renderVideoList() {
  const list = document.getElementById('video-list');
  const count = document.getElementById('video-count');
  const bracketInfo = document.getElementById('bracket-info');
  const launchBtn = document.getElementById('btn-launch');
  const min = getMinVideos();
  const filtered = getFilteredVideos();

  count.textContent = state.videos.length;
  launchBtn.disabled = state.videos.length < min;

  if (state.videos.length < min) {
    bracketInfo.textContent = `(${min - state.videos.length} de plus nécessaire)`;
    bracketInfo.style.color = 'var(--accent-pink)';
  } else {
    bracketInfo.textContent = `✓ Prêt ! (${state.videos.length} vidéos)`;
    bracketInfo.style.color = 'var(--accent-cyan)';
  }

  list.innerHTML = filtered.map((v, i) => {
    const realIndex = state.videos.indexOf(v);
    return `<div class="video-item" style="animation-delay:${i * 0.03}s">
      <span class="video-item-number">${realIndex + 1}</span>
      <img class="video-item-thumb" src="${v.thumbnail}" loading="lazy" />
      <div class="video-item-info">
        <div class="video-item-title">${v.title}</div>
        <div class="video-item-channel">${v.channel || ''}</div>
      </div>
      <button class="video-item-remove" data-index="${realIndex}">✕</button>
    </div>`;
  }).join('');

  list.querySelectorAll('.video-item-remove').forEach(btn => {
    btn.addEventListener('click', () => { state.videos.splice(parseInt(btn.dataset.index), 1); renderChannelFilter(); renderVideoList(); });
  });
}

async function addVideo() {
  const input = document.getElementById('input-url');
  const url = input.value.trim();
  if (!url) { showToast('Colle une URL YouTube !', true); return; }
  const videoId = extractVideoId(url);
  if (!videoId) { showToast('URL invalide !', true); return; }
  if (state.videos.some(v => v.id === videoId)) { showToast('Déjà ajoutée !', true); return; }

  const addBtn = document.getElementById('btn-add');
  addBtn.disabled = true; addBtn.textContent = '...';
  const info = await fetchVideoInfo(videoId);
  state.videos.push(info);
  input.value = '';
  renderChannelFilter();
  renderVideoList();
  addBtn.disabled = false; addBtn.textContent = '+ Ajouter';
  showToast(`"${info.title}" ajoutée !`);
  input.focus();
}

// ===== LAUNCH =====

function launchGame() {
  if (state.gameMode === 'tournament') { generateBracket(); showScreen('duel'); renderDuel(); }
  else if (state.gameMode === 'multichoice') { startMultiChoice(); }
  else if (state.gameMode === 'ranking') { startRanking(); }
}

// ===== TOURNAMENT =====

function generateBracket() {
  const sel = shuffle(state.videos).slice(0, state.bracketSize);
  state.bracket = []; state.currentRound = 0; state.currentMatch = 0;
  state.results = []; state.eliminationOrder = [];
  const first = [];
  for (let i = 0; i < sel.length; i += 2) first.push({ video1: sel[i], video2: sel[i + 1], winner: null, loser: null });
  state.bracket.push(first);
}

function selectWinner(side) {
  if (state.isAnimating) return;
  state.isAnimating = true;
  const m = state.bracket[state.currentRound][state.currentMatch];
  const w = side === 'left' ? m.video1 : m.video2;
  const l = side === 'left' ? m.video2 : m.video1;
  m.winner = w; m.loser = l;
  state.eliminationOrder.push({ video: l, round: state.currentRound, roundName: getRoundName(state.bracketSize, state.currentRound) });

  const lc = document.getElementById('duel-left'), rc = document.getElementById('duel-right');
  if (side === 'left') { lc.classList.add('winner'); rc.classList.add('loser'); }
  else { rc.classList.add('winner'); lc.classList.add('loser'); }

  setTimeout(() => {
    lc.classList.remove('winner', 'loser'); rc.classList.remove('winner', 'loser');
    state.isAnimating = false; advanceMatch();
  }, 1000);
}

function advanceMatch() {
  const cur = state.bracket[state.currentRound];
  if (state.currentMatch < cur.length - 1) { state.currentMatch++; renderDuel(); }
  else {
    const winners = cur.map(m => m.winner);
    if (winners.length === 1) { finishGame(winners[0]); }
    else {
      const next = [];
      for (let i = 0; i < winners.length; i += 2) next.push({ video1: winners[i], video2: winners[i + 1], winner: null, loser: null });
      state.bracket.push(next); state.currentRound++; state.currentMatch = 0; renderDuel();
    }
  }
}

function renderDuel() {
  const m = state.bracket[state.currentRound][state.currentMatch];
  const tr = Math.log2(state.bracketSize);
  const rm = state.bracket[state.currentRound].length;
  document.getElementById('round-label').textContent = getRoundName(state.bracketSize, state.currentRound);
  document.getElementById('match-counter').textContent = `Match ${state.currentMatch + 1}/${rm}`;
  let t = 0, d = 0;
  for (let r = 0; r <= state.currentRound; r++) { const s = state.bracketSize / Math.pow(2, r + 1); t += s; d += r < state.currentRound ? s : state.currentMatch; }
  for (let r = state.currentRound + 1; r < tr; r++) t += state.bracketSize / Math.pow(2, r + 1);
  document.getElementById('progress-bar').style.width = `${(d / t) * 100}%`;
  document.getElementById('embed-left').innerHTML = `<iframe src="https://www.youtube.com/embed/${m.video1.id}?rel=0&modestbranding=1" allowfullscreen allow="autoplay; encrypted-media"></iframe>`;
  document.getElementById('embed-right').innerHTML = `<iframe src="https://www.youtube.com/embed/${m.video2.id}?rel=0&modestbranding=1" allowfullscreen allow="autoplay; encrypted-media"></iframe>`;
  document.getElementById('title-left').textContent = m.video1.title;
  document.getElementById('title-right').textContent = m.video2.title;
}

// ===== MULTI-CHOICE =====

function startMultiChoice() {
  const gs = state.mcGroupSize;
  const all = shuffle(state.videos);
  state.mcRounds = []; state.mcCurrentRound = 0;
  state.results = []; state.eliminationOrder = [];
  let pool = [...all]; const groups = [];
  while (pool.length >= gs) groups.push(pool.splice(0, gs));
  if (pool.length > 0 && groups.length > 0) groups[groups.length - 1].push(...pool);
  else if (pool.length > 0) groups.push(pool);
  state.mcRounds = [groups];
  showScreen('multichoice'); renderMultiChoice();
}

function renderMultiChoice() {
  const rounds = state.mcRounds;
  const cg = rounds[rounds.length - 1];
  const gi = state.mcCurrentRound;
  const group = cg[gi];

  document.getElementById('mc-round-label').textContent = cg.length === 1 && group.length <= 2 ? '🏆 Finale' : `🎯 Round ${rounds.length}`;
  document.getElementById('mc-match-counter').textContent = `Groupe ${gi + 1}/${cg.length}`;
  const totalG = rounds.reduce((s, r) => s + r.length, 0);
  const doneG = rounds.slice(0, -1).reduce((s, r) => s + r.length, 0) + gi;
  document.getElementById('mc-progress-bar').style.width = `${(doneG / totalG) * 100}%`;

  const grid = document.getElementById('mc-grid');
  grid.className = `mc-grid mc-grid-${group.length <= 4 ? 4 : 6}`;
  grid.innerHTML = group.map((v, i) => `
    <div class="mc-card" style="animation-delay:${i * 0.1}s">
      <div class="mc-card-thumb"><img src="${v.thumbnail}" alt="${v.title}" /></div>
      <div class="mc-card-title">${v.title}</div>
      <div class="mc-card-channel">${v.channel || ''}</div>
      <button class="btn btn-choose mc-choose-btn" data-index="${i}">👍 Choisir</button>
    </div>`).join('');

  grid.querySelectorAll('.mc-choose-btn').forEach(btn => {
    btn.addEventListener('click', () => mcSelect(parseInt(btn.dataset.index)));
  });
}

function mcSelect(idx) {
  const rounds = state.mcRounds;
  const cg = rounds[rounds.length - 1];
  const group = cg[state.mcCurrentRound];
  const winner = group[idx];

  group.forEach((v, i) => { if (i !== idx) state.eliminationOrder.push({ video: v, round: rounds.length - 1, roundName: `Round ${rounds.length}` }); });
  document.querySelectorAll('.mc-card').forEach((c, i) => c.classList.add(i === idx ? 'winner' : 'loser'));

  setTimeout(() => {
    if (!cg._winners) cg._winners = [];
    cg._winners.push(winner);
    if (state.mcCurrentRound < cg.length - 1) { state.mcCurrentRound++; renderMultiChoice(); }
    else {
      const w = cg._winners;
      if (w.length === 1) { state.results = [w[0]];[...state.eliminationOrder].reverse().forEach(e => state.results.push(e.video)); showScreen('results'); renderResults(); launchConfetti(); }
      else if (w.length <= state.mcGroupSize) { state.mcRounds.push([[...w]]); state.mcCurrentRound = 0; renderMultiChoice(); }
      else {
        const gs = state.mcGroupSize; let p = [...w]; const ng = [];
        while (p.length > gs) ng.push(p.splice(0, gs));
        if (p.length > 0) ng.push(p);
        state.mcRounds.push(ng); state.mcCurrentRound = 0; renderMultiChoice();
      }
    }
  }, 800);
}

// ===== RANKING (bottom-up: 5th → 1st, with video embeds) =====

function startRanking() {
  const all = shuffle(state.videos);
  state.rankGroupSize = 5;
  state.rankGroups = [];
  state.rankCurrentGroup = 0;
  state.rankCurrentPos = 0;
  state.rankGroupResults = [];
  state.rankFinalVideos = [];
  state.rankOrder = [];
  state.results = [];

  // Split into groups of 5
  let pool = [...all];
  while (pool.length > 0) {
    state.rankGroups.push(pool.splice(0, 5));
  }

  // If only 1 group, simple ranking
  if (state.rankGroups.length === 1) {
    state.rankPhase = 'final';
    state.rankFinalVideos = state.rankGroups[0];
  } else {
    state.rankPhase = 'groups';
  }

  showScreen('ranking');
  renderRanking();
}

function renderRanking() {
  const isGroupPhase = state.rankPhase === 'groups';
  const currentVideos = isGroupPhase
    ? state.rankGroups[state.rankCurrentGroup]
    : state.rankFinalVideos;
  const groupCount = state.rankGroups.length;
  const currentSize = currentVideos.length;

  // We rank from last to first (5th → 1st)
  // rankCurrentPos counts how many we've placed (0, 1, 2...)
  // The actual rank being placed = currentSize - rankCurrentPos (e.g. 5, 4, 3, 2, 1)
  const placingRank = currentSize - state.rankCurrentPos;

  // Header
  if (isGroupPhase && groupCount > 1) {
    document.getElementById('rank-label').textContent = `📊 Groupe ${state.rankCurrentGroup + 1}/${groupCount}`;
  } else if (state.rankPhase === 'final' && groupCount > 1) {
    document.getElementById('rank-label').textContent = '🏆 Classement Final';
  } else {
    document.getElementById('rank-label').textContent = '📊 Classe les vidéos';
  }

  const ordinals = ['1er', '2ème', '3ème', '4ème', '5ème', '6ème', '7ème', '8ème', '9ème', '10ème'];
  const rankLabel = ordinals[placingRank - 1] || placingRank + 'ème';

  document.getElementById('rank-counter').textContent = `Place n°${placingRank}/${currentSize}`;
  document.getElementById('rank-instruction').textContent =
    state.rankCurrentPos < currentSize
      ? placingRank === currentSize
        ? `Clique sur ta PIRE vidéo pour la placer ${rankLabel} (dernier)`
        : placingRank === 1
          ? `🏆 Dernière vidéo → elle est 1ère !`
          : `Clique sur la pire vidéo restante pour la placer ${rankLabel}`
      : 'Terminé !';

  // Render available choices (with video embeds!)
  const remaining = currentVideos.filter(v => !state.rankOrder.some(r => r.id === v.id));
  const choices = document.getElementById('rank-choices');

  // Auto-place the last video
  if (remaining.length === 1 && state.rankCurrentPos < currentSize) {
    state.rankOrder.push(remaining[0]);
    state.rankCurrentPos++;
    // Ranking complete for this group — finish
    setTimeout(() => finishCurrentRankGroup(), 300);
    choices.innerHTML = '';
    renderRankSlots(currentSize, placingRank, ordinals);
    return;
  }

  choices.innerHTML = remaining.map((v, i) => `
    <div class="rank-choice-card" style="animation-delay:${i * 0.08}s">
      <div class="rank-choice-embed">
        <iframe src="https://www.youtube.com/embed/${v.id}?rel=0&modestbranding=1" allowfullscreen allow="autoplay; encrypted-media"></iframe>
      </div>
      <div class="rank-choice-title">${v.title}</div>
      <div class="rank-choice-channel">${v.channel || ''}</div>
      <button class="btn btn-choose rank-pick-btn" data-id="${v.id}">
        ${placingRank === currentSize ? '👎 Placer dernier' : `Placer ${rankLabel}`}
      </button>
    </div>`).join('');

  choices.querySelectorAll('.rank-pick-btn').forEach(btn => {
    btn.addEventListener('click', () => rankPick(btn.dataset.id));
  });

  renderRankSlots(currentSize, placingRank, ordinals);
}

function renderRankSlots(currentSize, placingRank, ordinals) {
  const slots = document.getElementById('rank-slots');
  slots.innerHTML = '';
  // Display slots 1 → N, filled from the bottom up
  for (let i = 0; i < currentSize; i++) {
    // In rankOrder: index 0 = last place, index 1 = 2nd last, etc.
    // Slot i (0 = 1st place): filled by rankOrder[currentSize - 1 - i]
    const orderIdx = currentSize - 1 - i;
    const v = state.rankOrder[orderIdx];
    const filled = !!v;
    const isCurrent = (i + 1) === placingRank;
    const medal = i < 3 ? ['🥇', '🥈', '🥉'][i] : '';
    slots.innerHTML += `<div class="rank-slot ${filled ? 'filled' : ''} ${isCurrent ? 'current' : ''}">
      <span class="rank-slot-num">${medal} ${ordinals[i] || (i + 1) + 'ème'}</span>
      <div class="rank-slot-content">${v ? `<img src="${v.thumbnail}" class="rank-slot-thumb" /><span>${v.title}</span>` : ''}</div>
    </div>`;
  }
}

function rankPick(videoId) {
  const isGroupPhase = state.rankPhase === 'groups';
  const currentVideos = isGroupPhase ? state.rankGroups[state.rankCurrentGroup] : state.rankFinalVideos;
  const video = currentVideos.find(v => v.id === videoId);
  if (!video) return;

  // Push to rankOrder (first pick = last place, ..., last pick = 1st place)
  state.rankOrder.push(video);
  state.rankCurrentPos++;

  if (state.rankCurrentPos >= currentVideos.length) {
    finishCurrentRankGroup();
  } else {
    renderRanking();
  }
}

function finishCurrentRankGroup() {
  const isGroupPhase = state.rankPhase === 'groups';

  if (isGroupPhase) {
    // rankOrder is reversed (index 0 = worst), so reverse for results (index 0 = best)
    state.rankGroupResults.push([...state.rankOrder].reverse());

    if (state.rankCurrentGroup < state.rankGroups.length - 1) {
      state.rankCurrentGroup++;
      state.rankCurrentPos = 0;
      state.rankOrder = [];
      renderRanking();
    } else {
      // All groups done — collect top 2 from each for final
      state.rankFinalVideos = [];
      state.rankGroupResults.forEach(group => {
        const take = Math.min(2, group.length);
        for (let i = 0; i < take; i++) state.rankFinalVideos.push(group[i]);
      });

      if (state.rankFinalVideos.length <= 1) {
        state.results = state.rankFinalVideos;
        finishRanking();
      } else {
        state.rankPhase = 'final';
        state.rankCurrentPos = 0;
        state.rankOrder = [];
        renderRanking();
      }
    }
  } else {
    // Final done! Reverse rankOrder so index 0 = best
    state.results = [...state.rankOrder].reverse();
    finishRanking();
  }
}

function finishRanking() {
  showScreen('results');
  renderResults();
  launchConfetti();
}

function finishGame(champ) {
  state.results = [champ];
  [...state.eliminationOrder].reverse().forEach(e => state.results.push(e.video));
  showScreen('results'); renderResults(); launchConfetti();
}

// ===== RESULTS =====

function renderResults() {
  const podium = document.getElementById('podium');
  const rankingList = document.getElementById('ranking-list');
  const winnerEmbed = document.getElementById('winner-video-embed');
  const champ = state.results[0];

  winnerEmbed.innerHTML = `<div class="winner-video-wrapper">
    <iframe src="https://www.youtube.com/embed/${champ.id}?autoplay=1&rel=0&modestbranding=1" allowfullscreen allow="autoplay; encrypted-media"></iframe>
    <button class="btn-stop-video" id="btn-stop-video">⏹ Arrêter</button>
  </div>`;
  document.getElementById('btn-stop-video').addEventListener('click', () => { winnerEmbed.innerHTML = ''; winnerEmbed.classList.add('stopped'); });

  const saveBtn = document.getElementById('btn-save-tournament');
  if (saveBtn) saveBtn.style.display = state.user ? 'inline-flex' : 'none';

  // Show "Nouveau classement" button only for ranking mode
  const newRankBtn = document.getElementById('btn-new-ranking');
  if (newRankBtn) newRankBtn.style.display = state.gameMode === 'ranking' ? 'inline-flex' : 'none';

  const po = [
    state.results[1] ? { video: state.results[1], rank: 2, cls: 'silver' } : null,
    { video: state.results[0], rank: 1, cls: 'gold' },
    state.results[2] ? { video: state.results[2], rank: 3, cls: 'bronze' } : null,
  ].filter(Boolean);

  podium.innerHTML = po.map(p => `<div class="podium-item podium-${p.cls}">
    <div class="podium-rank ${p.cls}">#${p.rank}</div>
    <div class="podium-thumb"><img src="${p.video.thumbnail}" /></div>
    <div class="podium-title">${p.video.title}</div>
    <div class="podium-channel">${p.video.channel || ''}</div>
    <div class="podium-base">${p.rank}</div>
  </div>`).join('');

  rankingList.innerHTML = state.results.map((v, i) => {
    let lbl = '';
    if (i === 0) lbl = '🏆 Champion';
    else if (state.gameMode === 'ranking') lbl = `#${i + 1}`;
    else { const e = state.eliminationOrder.find(e => e.video.id === v.id); lbl = e ? `Éliminé en ${e.roundName}` : ''; }
    return `<div class="ranking-item" style="animation-delay:${i * 0.05}s">
      <span class="ranking-position">${i + 1}</span>
      <img class="ranking-thumb" src="${v.thumbnail}" />
      <div class="ranking-item-info"><span class="ranking-name">${v.title}</span><span class="ranking-channel">${v.channel || ''}</span></div>
      <span class="ranking-round">${lbl}</span>
    </div>`;
  }).join('');
}

// ===== CONFETTI =====
function launchConfetti() {
  const c = document.getElementById('confetti-container'); c.innerHTML = '';
  const colors = ['#a855f7', '#ec4899', '#6366f1', '#22d3ee', '#f59e0b', '#10b981', '#ef4444'];
  for (let i = 0; i < 80; i++) {
    const p = document.createElement('div'); p.className = 'confetti-piece';
    p.style.left = `${Math.random() * 100}%`; p.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
    p.style.width = `${6 + Math.random() * 8}px`; p.style.height = `${6 + Math.random() * 8}px`;
    p.style.borderRadius = Math.random() > 0.5 ? '50%' : '2px';
    p.style.animationDuration = `${2 + Math.random() * 3}s`; p.style.animationDelay = `${Math.random() * 2}s`;
    c.appendChild(p);
  }
  setTimeout(() => c.innerHTML = '', 6000);
}

// ===== CREATE SCREEN SETUP =====
function setupCreateScreen() {
  const t = { tournament: '⚔️ Crée ton tournoi', multichoice: '🎯 Choix multiple', ranking: '📊 Classement' };
  document.getElementById('create-title').textContent = t[state.gameMode] || t.tournament;
  document.getElementById('bracket-size-section').style.display = state.gameMode === 'tournament' ? '' : 'none';
  document.getElementById('multichoice-size-section').style.display = state.gameMode === 'multichoice' ? '' : 'none';
  renderChannelFilter();
  renderVideoList();
}

// ===== INIT =====
function init() {
  getRedirectResult(auth).then(r => { if (r?.user) showToast('Connecté !'); }).catch(() => { });
  onAuthStateChanged(auth, u => { state.user = u || null; updateAuthUI(); });

  // Mode selection
  document.querySelectorAll('.mode-card').forEach(card => {
    card.addEventListener('click', () => { state.gameMode = card.dataset.mode; showScreen('create'); setupCreateScreen(); });
  });

  // Back
  document.getElementById('btn-back-home').addEventListener('click', () => showScreen('home'));
  document.getElementById('btn-back-home-2').addEventListener('click', () => showScreen('home'));

  // Search
  document.getElementById('btn-search').addEventListener('click', async () => {
    const q = document.getElementById('input-search').value.trim();
    if (!q) { showToast('Tape un mot-clé !', true); return; }
    const btn = document.getElementById('btn-search');
    btn.disabled = true; btn.textContent = '...';
    const results = await searchYouTube(q);
    renderSearchResults(results);
    btn.disabled = false; btn.textContent = '🔍 Rechercher';
  });
  document.getElementById('input-search').addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('btn-search').click();
  });

  // URL add
  document.getElementById('btn-add').addEventListener('click', addVideo);
  document.getElementById('input-url').addEventListener('keydown', e => { if (e.key === 'Enter') addVideo(); });

  // Spotify import
  document.getElementById('btn-spotify-import').addEventListener('click', importPlaylist);
  document.getElementById('input-spotify').addEventListener('keydown', e => { if (e.key === 'Enter') importPlaylist(); });

  // Bracket size
  document.getElementById('size-options').addEventListener('click', e => {
    const b = e.target.closest('.size-btn'); if (!b) return;
    document.querySelectorAll('#size-options .size-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active'); state.bracketSize = parseInt(b.dataset.size); renderVideoList();
  });

  // MC size
  document.getElementById('mc-size-options').addEventListener('click', e => {
    const b = e.target.closest('.mc-size-btn'); if (!b) return;
    document.querySelectorAll('.mc-size-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active'); state.mcGroupSize = parseInt(b.dataset.size); renderVideoList();
  });

  // Launch
  document.getElementById('btn-launch').addEventListener('click', () => {
    const min = getMinVideos();
    if (state.videos.length < min) { showToast(`Il faut au moins ${min} vidéos !`, true); return; }
    launchGame();
  });

  // Duel
  document.getElementById('btn-choose-left').addEventListener('click', () => selectWinner('left'));
  document.getElementById('btn-choose-right').addEventListener('click', () => selectWinner('right'));

  // Results
  document.getElementById('btn-replay').addEventListener('click', () => { stopWinnerVideo(); launchGame(); });
  document.getElementById('btn-new-ranking').addEventListener('click', () => {
    stopWinnerVideo();
    // Restart ranking with same videos (for screen-share sessions)
    startRanking();
  });
  document.getElementById('btn-new-tournament').addEventListener('click', () => {
    stopWinnerVideo(); state.videos = []; state.results = []; state.eliminationOrder = [];
    state.channelFilter = null; showScreen('home');
  });
  document.getElementById('btn-save-tournament').addEventListener('click', saveTournament);

  // Presets
  document.getElementById('btn-save-preset').addEventListener('click', savePreset);
  document.getElementById('btn-load-preset').addEventListener('click', loadPresets);

  renderVideoList();
}

init();
