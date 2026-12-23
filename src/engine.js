// Ponte com o YouTube Music. Roda dentro da página oficial (que fica escondida)
// e usa o próprio site para buscar, listar e tocar. Não lê cookies nem senhas.
(() => {
  if (location.hostname !== 'music.youtube.com' || window.top !== window) return;

  const send = (msg) => window.ipc.postMessage(JSON.stringify(msg));
  const $ = (sel) => document.querySelector(sel);
  const app = () => $('ytmusic-app');
  const player = () => $('#movie_player');
  const store = () => app().networkManager.store.store;

  // ---------- Leitura das respostas do site ----------

  const text = (o) => (o?.runs ? o.runs.map((r) => r.text).join('') : o?.simpleText) || '';

  const image = (o, want = 320) => {
    const list =
      o?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
      o?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
      o?.thumbnails;
    if (!list?.length) return '';
    const best = list.find((t) => t.width >= want) || list[list.length - 1];
    // Capas do Google aceitam o tamanho na própria URL.
    return /googleusercontent\.com|ggpht\.com/.test(best.url)
      ? best.url.replace(/=w\d+-h\d+/, `=w${want}-h${want}`)
      : best.url;
  };

  const playOf = (ep) => {
    const w = ep?.watchEndpoint || ep?.watchPlaylistEndpoint;
    return w ? { videoId: w.videoId, playlistId: w.playlistId, params: w.params } : null;
  };
  const goOf = (ep) => {
    const b = ep?.browseEndpoint;
    if (!b?.browseId) return null;
    const type =
      b.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
    return { browseId: b.browseId, params: b.params, artist: /ARTIST|USER_CHANNEL/.test(type) };
  };
  const overlayPlay = (o) =>
    playOf(
      o?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint,
    );

  function item(raw) {
    const two = raw.musicTwoRowItemRenderer;
    if (two) {
      const go = goOf(two.navigationEndpoint);
      return {
        t: text(two.title),
        s: text(two.subtitle),
        img: image(two.thumbnailRenderer),
        play: playOf(two.navigationEndpoint) || overlayPlay(two.thumbnailOverlay),
        go,
        round: !!go?.artist,
        wide: /RECTANGLE_16_9/.test(two.aspectRatio || ''),
      };
    }
    const row = raw.musicResponsiveListItemRenderer;
    if (row) {
      const cols = (row.flexColumns || []).map(
        (c) => c.musicResponsiveListItemFlexColumnRenderer?.text,
      );
      const titleEp = cols[0]?.runs?.[0]?.navigationEndpoint;
      const go = goOf(row.navigationEndpoint);
      const videoId = row.playlistItemData?.videoId;
      return {
        t: text(cols[0]),
        s: cols.slice(1).map(text).filter(Boolean).join(' • '),
        dur: text(row.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text),
        img: image(row.thumbnail, 120),
        play: overlayPlay(row.overlay) || playOf(titleEp) || (videoId ? { videoId } : null),
        go,
        round: !!go?.artist,
        row: true,
        off: row.musicItemRendererDisplayPolicy === 'MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT',
      };
    }
    const mood = raw.musicNavigationButtonRenderer;
    if (mood) return { t: text(mood.buttonText), go: goOf(mood.clickCommand), mood: true };
    return null;
  }

  const items = (list) => (list || []).map(item).filter((i) => i && i.t && (i.play || i.go));

  const contToken = (node) =>
    node?.continuations?.[0]?.nextContinuationData?.continuation ||
    node?.contents?.at?.(-1)?.continuationItemRenderer?.continuationEndpoint?.continuationCommand
      ?.token ||
    null;

  function sections(contents) {
    const out = [];
    let loose = null;
    for (const c of contents || []) {
      const list = c.musicCarouselShelfRenderer || c.musicImmersiveCarouselShelfRenderer;
      const shelf = c.musicShelfRenderer || c.musicPlaylistShelfRenderer;
      if (c.itemSectionRenderer) {
        // A busca devolve cada resultado solto: junta todos numa lista só.
        const found = items(c.itemSectionRenderer.contents);
        if (found.length) {
          if (!loose) out.push((loose = { title: 'Resultados', items: [] }));
          loose.items.push(...found);
        } else out.push(...sections(c.itemSectionRenderer.contents));
        continue;
      }
      if (list) {
        const h = list.header?.musicCarouselShelfBasicHeaderRenderer;
        out.push({
          title: text(h?.title),
          strap: text(h?.strapline),
          more:
            goOf(h?.moreContentButton?.buttonRenderer?.navigationEndpoint) ||
            goOf(h?.title?.runs?.[0]?.navigationEndpoint),
          items: items(list.contents),
        });
      } else if (shelf) {
        out.push({
          title: text(shelf.title),
          more: goOf(shelf.bottomEndpoint) || goOf(shelf.title?.runs?.[0]?.navigationEndpoint),
          items: items(shelf.contents),
          cont: contToken(shelf),
        });
      } else if (c.gridRenderer) {
        out.push({
          title: text(c.gridRenderer.header?.gridHeaderRenderer?.title),
          items: items(c.gridRenderer.items),
          grid: true,
          cont: contToken(c.gridRenderer),
        });
      } else if (c.musicCardShelfRenderer) {
        const k = c.musicCardShelfRenderer;
        const ep = k.title?.runs?.[0]?.navigationEndpoint;
        const go = goOf(ep);
        const play =
          playOf(ep) ||
          (k.buttons || []).map((b) => playOf(b.buttonRenderer?.command)).find(Boolean) ||
          null;
        out.push({
          title: 'Melhor resultado',
          top: { t: text(k.title), s: text(k.subtitle), img: image(k.thumbnail), go, play, round: !!go?.artist },
          items: items(k.contents),
        });
      }
    }
    return out.filter((s) => s.items.length || s.top);
  }

  function header(h, extra) {
    const r =
      h?.musicImmersiveHeaderRenderer ||
      h?.musicVisualHeaderRenderer ||
      h?.musicDetailHeaderRenderer ||
      h?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicResponsiveHeaderRenderer ||
      h?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicDetailHeaderRenderer ||
      h?.musicResponsiveHeaderRenderer ||
      h?.musicHeaderRenderer ||
      extra;
    if (!r) return null;
    const plays = [
      playOf(r.playButton?.buttonRenderer?.navigationEndpoint),
      ...(r.buttons || []).map((b) => playOf(b.musicPlayButtonRenderer?.playNavigationEndpoint)),
    ].filter(Boolean);
    return {
      title: text(r.title),
      editable: !!h?.musicEditablePlaylistDetailHeaderRenderer,
      sub: [text(r.straplineTextOne), text(r.subtitle), text(r.secondSubtitle)]
        .filter(Boolean)
        .join(' • '),
      img: image(r.thumbnail, 480),
      play: plays[0] || null,
      artist: !!h?.musicImmersiveHeaderRenderer,
    };
  }

  function page(r) {
    const c = r.contents || {};
    const two = c.twoColumnBrowseResultsRenderer;
    const tabs = (
      c.singleColumnBrowseResultsRenderer ||
      c.tabbedSearchResultsRenderer ||
      two
    )?.tabs;
    const main = tabs?.find((t) => t.tabRenderer?.selected) || tabs?.[0];
    const first = main?.tabRenderer?.content?.sectionListRenderer;
    const list = two?.secondaryContents?.sectionListRenderer || first || c.sectionListRenderer;
    const inner = two ? first?.contents?.[0] : null;
    return {
      head: header(inner?.musicEditablePlaylistDetailHeaderRenderer || inner?.musicResponsiveHeaderRenderer ? inner : r.header),
      chips: (first?.header?.chipCloudRenderer?.chips || [])
        .map((x) => x.chipCloudChipRenderer)
        .filter((x) => x && text(x.text))
        .map((x) => ({
          t: text(x.text),
          on: !!x.isSelected,
          search: x.navigationEndpoint?.searchEndpoint?.params,
          go: goOf(x.navigationEndpoint),
        }))
        .filter((x) => x.search || x.go),
      sections: sections(list?.contents),
      cont: contToken(list),
    };
  }

  function morePage(r) {
    const c = r.continuationContents;
    const list =
      c?.sectionListContinuation || c?.musicPlaylistShelfContinuation || c?.musicShelfContinuation || c?.gridContinuation;
    const added = r.onResponseReceivedActions?.[0]?.appendContinuationItemsAction?.continuationItems;
    if (c?.sectionListContinuation) return { sections: sections(list.contents), cont: contToken(list) };
    const raw = added || list?.contents || list?.items;
    return { items: items(raw), cont: contToken({ continuations: list?.continuations, contents: raw }) };
  }

  // ---------- Estado do player ----------

  let last = '';
  let video = null;

  const open = (raw) =>
    raw?.playlistPanelVideoRenderer ||
    raw?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;

  // Muda sempre que a fila muda, para o layout saber quando pedir de novo.
  const kindOf = (i) => i?.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType || '';
  let queueItems = null;
  let autoItems = null;
  let queueRev = 0;

  function current() {
    const q = store().getState().queue;
    // O índice da fila às vezes fica atrasado: confere pelo vídeo carregado.
    const id = player()?.getVideoData?.()?.video_id;
    const picked = open(q.items?.[q.selectedItemIndex]);
    if (picked && (!id || picked.videoId === id)) return picked;
    // Pode estar tocando a outra versão (vídeo ou áudio) do mesmo item.
    return open((q.items || []).find((i) => open(i)?.videoId === id || versions(i).some((v) => v.videoId === id))) || picked || null;
  }

  /** A versão música e a versão vídeo do mesmo item da fila. */
  const versions = (raw) => {
    const w = raw?.playlistPanelVideoWrapperRenderer;
    return [w?.primaryRenderer, ...(w?.counterpart || []).map((x) => x.counterpartRenderer)].map((x) => x?.playlistPanelVideoRenderer).filter(Boolean);
  };

  function pushState(force) {
    try {
      const s = store().getState();
      const p = player();
      const now = current();
      if (s.queue.items !== queueItems || s.queue.automixItems !== autoItems) {
        queueItems = s.queue.items;
        autoItems = s.queue.automixItems;
        queueRev++;
      }
      const data = p?.getVideoData?.() || {};
      const id = data.video_id;
      // A fila pode sumir com a música ainda tocando: vale o que o player diz.
      const alone = !now && !!video && !video.paused && !!id;
      const both = (s.queue.items || []).find((i) => versions(i).some((v) => v.videoId === id));
      const played = (both ? versions(both).find((v) => v.videoId === id) : null) || now;
      const by = text(now?.longBylineText).split(' • ');
      const state = {
        videoId: now?.videoId || (alone ? id : ''),
        list: p?.getVideoData?.()?.list || '',
        title: text(now?.title) || (alone ? data.title || '' : ''),
        artist: by[0] || (alone ? data.author || '' : ''),
        album: by.length > 2 ? by[1] : '',
        img: alone ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : image(now?.thumbnail, 480),
        time: p?.getCurrentTime?.() || 0,
        dur: p?.getDuration?.() || 0,
        playing: !!video && !video.paused && !video.ended,
        moving: !!video && !video.paused && video.readyState > 2,
        ad: !!s.player.adPlaying,
        skip: !!s.player.adPlaying && !!$(SKIP)?.offsetParent,
        volume: p?.getVolume?.() ?? 100,
        muted: !!p?.isMuted?.(),
        like: $('ytmusic-player-bar ytmusic-like-button-renderer')?.getAttribute('like-status') || '',
        repeat: s.queue.repeatMode,
        shuffle: !!s.queue.shuffleEnabled,
        queue: queueRev,
        // Vídeo de verdade, e não a versão de áudio com a capa parada.
        isVideo: !!played && !!kindOf(played) && kindOf(played) !== 'MUSIC_VIDEO_TYPE_ATV',
        both: !!both && versions(both).length > 1,
        auto: s.queue.autoplay !== false,
        radio: !!s.queue.isInfinite,
      };
      const key = JSON.stringify({ ...state, time: Math.floor(state.time) });
      if (!force && key === last) return;
      last = key;
      send({ ev: 'state', state });
    } catch { /* a página ainda está montando */ }
  }

  // ---------- Comandos do app ----------

  const net = (path, body) => app().networkManager.fetch(path, body);
  const press = (sel) => $(sel)?.click();
  const SKIP = '.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button';
  const LIKE = 'ytmusic-player-bar ytmusic-like-button-renderer';

  const panel = (list) => (list || []).map(open).filter(Boolean).map((i) => ({
    videoId: i.videoId,
    t: text(i.title),
    s: text(i.shortBylineText),
    dur: text(i.lengthText),
    img: image(i.thumbnail, 120),
  }));

  // Com o vídeo à mostra, a página inteira vira só ele.
  const STAGE = `
    html.melyx-stage, html.melyx-stage body { background: #000 !important; overflow: hidden !important; }
    html.melyx-stage body * { visibility: hidden !important; transform: none !important; filter: none !important; contain: none !important; will-change: auto !important; }
    html.melyx-stage #movie_player { position: fixed !important; inset: 0 !important; width: 100vw !important; height: var(--melyx-h, 100vh) !important; z-index: 2147483647 !important; background: #000; }
    html.melyx-stage #movie_player, html.melyx-stage #movie_player * { visibility: visible !important; }
    html.melyx-stage #movie_player video { position: fixed !important; left: 0 !important; top: 0 !important; width: 100vw !important; height: var(--melyx-h, 100vh) !important; object-fit: contain !important; }
    html.melyx-stage.melyx-still, html.melyx-stage.melyx-still * { cursor: none !important; }
    #melyx-tools { display: none; }
    html.melyx-stage #melyx-tools { all: initial; position: fixed !important; right: 12px; bottom: 12px; z-index: 2147483647; display: flex; gap: 4px; padding: 4px; border-radius: 10px; background: rgb(16 14 20 / .8); transition: opacity .2s; }
    html.melyx-stage #melyx-tools, html.melyx-stage #melyx-tools * { visibility: visible !important; }
    html.melyx-stage.melyx-still #melyx-tools:not(:focus-within) { opacity: 0; pointer-events: none; }
    /* A legenda de baixo sobe junto quando a barra aparece na tela cheia. */
    html.melyx-stage #movie_player .ytp-caption-window-bottom { translate: 0 calc(100vh - var(--melyx-h, 100vh)); }
    /* Durante um anúncio, sobe para não cobrir o botão de pular do YouTube. */
    html.melyx-stage:has(#movie_player.ad-showing) #melyx-tools { bottom: 72px; }
    #melyx-tools button { all: unset; box-sizing: border-box; min-width: 36px; height: 34px; display: grid; place-items: center; border-radius: 7px; color: #f4f1f7; cursor: pointer; font: 600 13px "Segoe UI", sans-serif; }
    #melyx-tools button:hover { background: rgb(255 255 255 / .16); }
    #melyx-tools button:focus-visible { outline: 2px solid #fff; }
    #melyx-tools button:disabled { opacity: .35; cursor: default; background: none; }
    #melyx-tools button[aria-pressed=true] { box-shadow: inset 0 -3px #ff4d5e; }
    #melyx-tools svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
    #melyx-langs { position: absolute; right: 0; bottom: 48px; min-width: 210px; max-height: calc(100vh - 80px); overflow-y: auto; padding: 4px; border-radius: 10px; background: rgb(16 14 20 / .95); }
    #melyx-langs[hidden] { display: none; }
    #melyx-langs button { width: 100%; justify-items: start; padding: 0 12px; white-space: nowrap; font-weight: 400; }
    #melyx-langs button[aria-checked=true] { background: rgb(255 255 255 / .16); font-weight: 600; }`;

  // ---------- Botões dentro do vídeo ----------
  // As legendas do próprio vídeo. As feitas por quem publicou mantêm cores e posições.
  const cc = { on: false, lang: '', done: '' };
  const tracks = () => {
    const p = player();
    if (!p || p.classList.contains('ad-showing')) return [];
    return (p.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [])
      .map((t) => ({ id: t.vssId, lang: t.languageCode, auto: t.kind === 'asr', name: text(t.name) || t.languageCode }));
  };
  const best = (all) => all.find((t) => t.id === cc.lang)
    || all.find((t) => !t.auto && t.lang.startsWith('pt')) || all.find((t) => !t.auto) || all[0];
  async function applyCaptions() {
    const p = player();
    const id = p?.getVideoData?.()?.video_id;
    const all = tracks();
    if (!all.length) return;
    const want = cc.on ? best(all) : null;
    const key = `${id} ${want?.id || ''}`;
    if (cc.done === key) return;
    cc.done = key;
    if (!want) { p.setOption('captions', 'track', {}); return; }
    p.loadModule('captions');
    for (let n = 0; n < 25; n++) {
      const t = (p.getOption('captions', 'tracklist') || []).find((x) => x.vss_id === want.id);
      if (cc.done !== key) return;
      if (t) { p.setOption('captions', 'track', t); return; }
      await new Promise((r) => setTimeout(r, 200));
    }
    cc.done = '';
  }
  function caption(on, lang) {
    cc.on = on;
    if (lang) cc.lang = lang;
    applyCaptions();
    drawTools();
  }

  const staged = () => document.documentElement.classList.contains('melyx-stage');
  let tools = null;
  let size = '';
  function make(tag, props, ...kids) {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids);
    return n;
  }
  function drawing(d) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.append(p);
    return svg;
  }
  function buildTools() {
    const langs = make('div', { id: 'melyx-langs', hidden: true });
    const b = {
      cc: make('button', { textContent: 'CC', onclick: () => {
        const all = tracks();
        if (all.length < 2) return caption(!cc.on);
        langs.hidden = !langs.hidden;
        drawTools();
      } }),
      theater: make('button', { onclick: () => send({ ev: 'size', size: 'theater' }) }, drawing('M3 6h18v12H3z')),
      full: make('button', { onclick: () => send({ ev: 'size', size: 'full' }) }, drawing('M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5')),
    };
    const box = make('div', { id: 'melyx-tools' }, langs, b.cc, b.theater, b.full);
    // Nada daqui chega ao player: clicar num botão não pode pausar o vídeo.
    for (const k of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) box.addEventListener(k, (e) => e.stopPropagation());
    document.body.append(box);
    tools = { box, langs, ...b };
  }
  function drawTools() {
    if (!tools) return;
    const all = tracks();
    const label = (b, title, on) => { b.title = title; b.setAttribute('aria-label', title); b.setAttribute('aria-pressed', String(on)); };
    tools.cc.disabled = !all.length;
    label(tools.cc, all.length ? 'Legendas (C)' : 'Este vídeo não tem legendas', cc.on && all.length > 0);
    label(tools.theater, size === 'theater' ? 'Sair do modo teatro (T)' : 'Modo teatro (T)', size === 'theater');
    label(tools.full, size === 'full' ? 'Sair da tela cheia (F)' : 'Tela cheia (F)', size === 'full');
    if (all.length < 2) tools.langs.hidden = true;
    if (tools.langs.hidden) return;
    const now = cc.on ? best(all).id : '';
    const pick = (id, name) => {
      const b = make('button', { textContent: name, onclick: () => { tools.langs.hidden = true; caption(!!id, id); } });
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(id === now));
      return b;
    };
    tools.langs.replaceChildren(pick('', 'Desativadas'), ...all.map((t) => pick(t.id, t.name)));
  }
  let still = 0;
  let spot = '';
  addEventListener('mousemove', (e) => {
    // Mudar o tamanho da tela também gera este evento, com o mouse parado.
    const at = `${e.screenX},${e.screenY}`;
    if (!staged() || at === spot) return;
    spot = at;
    const root = document.documentElement;
    if (root.classList.contains('melyx-still')) drawTools();
    root.classList.remove('melyx-still');
    clearTimeout(still);
    still = setTimeout(() => { if (tools) tools.langs.hidden = true; root.classList.add('melyx-still'); }, 2500);
    send({ ev: 'move' });
  }, true);
  addEventListener('keydown', (e) => {
    if (!staged() || e.ctrlKey || e.altKey || e.metaKey) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!['f', 't', 'c', 'Escape', ' '].includes(key)) return;
    if (key === ' ' && e.target.closest?.('#melyx-tools')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (key === 'c') { if (tracks().length) caption(!cc.on); } else if (key === 'Escape' && tools && !tools.langs.hidden) tools.langs.hidden = true;
    else send({ ev: 'key', key });
  }, true);
  // Os botões voltar e avançar do mouse trocariam a página por baixo do vídeo.
  for (const k of ['mousedown', 'mouseup', 'auxclick']) {
    addEventListener(k, (e) => { if (staged() && e.button > 2) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  }
  addEventListener('dblclick', (e) => {
    if (!staged() || e.target.closest?.('#melyx-tools')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    send({ ev: 'size', size: 'full' });
  }, true);
  setInterval(() => { if (staged() && (cc.on || cc.done)) applyCaptions(); if (staged()) drawToolsIfNew(); }, 600);
  let drawn = '';
  function drawToolsIfNew() {
    const key = `${player()?.getVideoData?.()?.video_id} ${tracks().length}`;
    if (key !== drawn) { drawn = key; drawTools(); }
  }

  const ask = {
    browse: async (m) => page(await net('/browse', { browseId: m.browseId, ...(m.params && { params: m.params }) })),
    search: async (m) => page(await net('/search', { query: m.query, ...(m.params && { params: m.params }) })),
    more: async (m) => morePage(await net(m.search ? '/search' : '/browse', { continuation: m.token })),
    suggest: async (m) => {
      const r = await net('/music/get_search_suggestions', { input: m.query });
      return (r.contents || [])
        .flatMap((c) => c.searchSuggestionsSectionRenderer?.contents || [])
        .map((c) => text((c.searchSuggestionRenderer || c.historySuggestionRenderer)?.suggestion))
        .filter(Boolean);
    },
    queue: async () => {
      const q = store().getState().queue;
      return { items: panel(q.items), auto: panel(q.automixItems) };
    },
    // As playlists em que a pessoa pode guardar esta música.
    lists: async (m) => {
      const found = [];
      const dig = (o) => {
        if (!o || typeof o !== 'object') return;
        const p = o.playlistAddToOptionRenderer;
        if (p?.playlistId) found.push({ id: p.playlistId, title: text(p.title), has: p.containsSelectedVideos === 'ALL' });
        else Object.values(o).forEach(dig);
      };
      dig((await net('/playlist/get_add_to_playlist', { videoIds: [m.videoId] })).contents);
      return found.filter((p, i) => found.findIndex((x) => x.id === p.id) === i);
    },
    add: async (m) => {
      const r = await net('/browse/edit_playlist', { playlistId: m.playlistId, actions: [{ action: 'ACTION_ADD_VIDEO', addedVideoId: m.videoId }] });
      return { ok: r?.status === 'STATUS_SUCCEEDED' };
    },
    // Sugestões para completar uma playlist: o rádio dela ou, se está vazia, o de uma música.
    recs: async (m) => {
      const radio = async (body) => {
        const r = await net('/next', { ...body, enablePersistentPlaylistPanel: true, isAudioOnly: true });
        const tabs = r.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs;
        return panel(tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents);
      };
      let list = [];
      if (m.playlistId) list = await radio({ playlistId: `RDAMPL${m.playlistId}`, params: 'wAEB' }).catch(() => []);
      if (!list.length && m.videoId) list = await radio({ videoId: m.videoId, playlistId: `RDAMVM${m.videoId}` });
      return list;
    },
    // Onde estão a letra e os relacionados desta música, se houver.
    song: async (m) => {
      const r = await net('/next', { videoId: m.videoId, ...(m.playlistId && { playlistId: m.playlistId }) });
      const tabs = r.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
        ?.watchNextTabbedResultsRenderer?.tabs || [];
      const find = (kind) => tabs.map((t) => t.tabRenderer).filter((t) => t && !t.unselectable)
        .map((t) => t.endpoint?.browseEndpoint)
        .find((b) => b?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === `MUSIC_PAGE_TYPE_TRACK_${kind}`)?.browseId;
      return { lyrics: find('LYRICS'), related: find('RELATED') };
    },
    // O nome da conta, para a saudação.
    me: async () => {
      let name = '';
      const dig = (o) => {
        if (name || !o || typeof o !== 'object') return;
        if (o.activeAccountHeaderRenderer) name = text(o.activeAccountHeaderRenderer.accountName);
        else Object.values(o).forEach(dig);
      };
      dig((await net('/account/account_menu', {})).actions);
      return { name };
    },
    lyrics: async (m) => {
      const r = await net('/browse', { browseId: m.browseId });
      const d = (r.contents?.sectionListRenderer?.contents || []).map((c) => c.musicDescriptionShelfRenderer).find(Boolean);
      return { text: text(d?.description), from: text(d?.footer) };
    },
    create: async (m) => {
      const r = await net('/playlist/create', { title: m.title, privacyStatus: m.privacy, ...(m.videoId && { videoIds: [m.videoId] }) });
      if (!r?.playlistId) throw new Error('a playlist não foi criada');
      return { playlistId: r.playlistId };
    },
  };

  const act = {
    play({ videoId, playlistId, params, time }) {
      const ep = { ...(videoId && { videoId }), ...(playlistId && { playlistId }), ...(params && { params }), ...(time && { startTimeSeconds: Math.floor(time) }) };
      app().handleNavigationEndpoint(videoId ? { watchEndpoint: ep } : { watchPlaylistEndpoint: ep });
    },
    // Aperta a música na fila do próprio site, que assim não é refeita.
    jump({ videoId, nth }) {
      const all = [...document.querySelectorAll('ytmusic-player-queue-item')].filter((i) => i.data?.videoId === videoId);
      const it = all[nth] || all[0];
      if (it) (it.querySelector('ytmusic-play-button-renderer') || it).click();
      else act.play({ videoId });
    },
    stage(m) {
      if (!$('#melyx-stage')) {
        const s = document.createElement('style');
        s.id = 'melyx-stage';
        s.textContent = STAGE;
        document.head.append(s);
      }
      const root = document.documentElement;
      if (!tools) buildTools();
      // Na tela cheia, a barra de baixo cobre um pedaço do vídeo sem encolher ele.
      root.style.setProperty('--melyx-h', m.tall ? `${m.tall}px` : '100vh');
      size = m.size || '';
      if (!m.on) tools.langs.hidden = true;
      if (!!m.on !== staged()) { root.classList.toggle('melyx-stage', !!m.on); root.classList.toggle('melyx-still', !!m.on); }
      drawTools();
    },
    caption: () => { if (tracks().length) caption(!cc.on); },
    // O alternador do próprio site, quando a música tem as duas versões.
    version(m) {
      const p = player();
      const from = p.getVideoData().video_id;
      const both = (store().getState().queue.items || []).find((i) => versions(i).some((v) => v.videoId === from));
      const to = versions(both).find((v) => (kindOf(v) !== 'MUSIC_VIDEO_TYPE_ATV') === !!m.video)?.videoId;
      if (!to) return;
      const at = p.getCurrentTime();
      // Antes de trocar: o próprio site pausa por um instante no meio da troca.
      const paused = version ? version.paused : !!video?.paused;
      press(`ytmusic-av-toggle .${m.video ? 'video' : 'song'}-button`);
      // Desistiu antes de trocar: basta cancelar a troca que estava a caminho.
      if (to === from) {
        if (version && !paused) p.playVideo();
        version = null;
        return;
      }
      const since = performance.now();
      const mine = (version = { paused });
      let asked = false;
      let settled = 0;
      const follow = () => {
        if (version !== mine) return;
        const waited = performance.now() - since;
        const id = p.getVideoData()?.video_id;
        if (waited > 60000 || (id !== from && id !== to)) { version = null; return; }
        if (id === from && !asked && waited > 1200) {
          // O site às vezes leva vários segundos: nesse caso, carrega a outra versão direto.
          asked = true;
          p.loadVideoById({ videoId: to, startSeconds: at });
        }
        const ad = p.classList.contains('ad-showing');
        const state = p.getPlayerState();
        if (id === to && !ad && !mine.paused && (state === 2 || state === 5)) p.playVideo();
        if (!settled && id === to && !ad && p.getDuration() && state === 1) {
          // Continua de onde estava, em vez de recomeçar.
          if (p.getCurrentTime() < at - 3 && at < p.getDuration() - 5) p.seekTo(at, true);
          if (mine.paused) { p.pauseVideo(); version = null; return; }
          settled = performance.now();
        }
        // Fica de olho mais um pouco: o site ainda pode pausar logo depois de trocar.
        if (settled && performance.now() - settled > 1500) { version = null; return; }
        setTimeout(follow, 200);
      };
      setTimeout(follow, 200);
    },
    // A preferência de reprodução automática do site: vale para as próximas filas também.
    auto(m) {
      store().dispatch({ type: 'HAS_USER_CHANGED_DEFAULT_AUTOPLAY_MODE', payload: true });
      store().dispatch({ type: 'SET_AUTOPLAY_ENABLED', payload: !!m.on });
    },
    toggle() {
      const play = version ? version.paused : !(video && !video.paused);
      if (version) version.paused = !play;
      play ? player().playVideo() : player().pauseVideo();
    },
    pause() { player()?.pauseVideo?.(); },
    next: () => press('ytmusic-player-bar .next-button'),
    prev: () => press('ytmusic-player-bar .previous-button'),
    seek: (m) => player().seekTo(m.time, true),
    volume(m) { player().unMute(); player().setVolume(m.value); },
    mute() { player().isMuted() ? player().unMute() : player().mute(); },
    like: () => press(`${LIKE} .like button`),
    dislike: () => press(`${LIKE} .dislike button`),
    shuffle: () => $('ytmusic-player-bar')?.onShuffleButtonClick(),
    repeat: () => $('ytmusic-player-bar')?.onRepeatButtonClick(),
    // Só o botão que o próprio site oferece, quando ele aparece.
    skipAd: () => press(SKIP),
    login() {
      // Tocando, o site pergunta "deseja sair?" e prende a troca de página.
      act.pause();
      const link = $('a[href*="accounts.google.com/ServiceLogin"]')?.href;
      setTimeout(() => {
        location.href = link || 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F';
      }, 400);
    },
    hello: () => started && hello(),
  };

  window.__melyx = async (m) => {
    if (ask[m.cmd]) {
      try {
        send({ ev: 'reply', id: m.id, data: await ask[m.cmd](m) });
      } catch (e) {
        send({ ev: 'reply', id: m.id, error: String(e?.message || e?.error?.message || e) });
      }
      return;
    }
    try { act[m.cmd]?.(m); } catch (e) { send({ ev: 'error', error: String(e?.message || e) }); }
    for (const ms of [120, 700]) setTimeout(() => pushState(true), ms);
  };

  let version = null;
  let started = false;
  function hello() {
    send({ ev: 'ready', page: performance.timeOrigin, loggedIn: !!window.ytcfg.get('LOGGED_IN') });
    pushState(true);
  }

  function start() {
    if (!app()?.networkManager?.store?.store || !window.ytcfg) return setTimeout(start, 200);
    store().subscribe(() => pushState());
    const watch = () => {
      const v = $('#movie_player video');
      if (v && v !== video) {
        video = v;
        for (const ev of ['play', 'pause', 'timeupdate', 'volumechange', 'durationchange', 'ended', 'seeked'])
          v.addEventListener(ev, () => pushState());
      }
    };
    watch();
    new MutationObserver(watch).observe(document.body, { childList: true, subtree: true });
    started = true;
    hello();
  }
  document.readyState === 'loading' ? addEventListener('DOMContentLoaded', start) : start();
})();
