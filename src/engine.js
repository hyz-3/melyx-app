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

  function current() {
    const q = store().getState().queue;
    const open = (raw) =>
      raw?.playlistPanelVideoRenderer ||
      raw?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
    // O índice da fila às vezes fica atrasado: confere pelo vídeo carregado.
    const id = player()?.getVideoData?.()?.video_id;
    const picked = open(q.items?.[q.selectedItemIndex]);
    if (picked && (!id || picked.videoId === id)) return picked;
    return (q.items || []).map(open).find((i) => i?.videoId === id) || picked || null;
  }

  function pushState(force) {
    try {
      const s = store().getState();
      const p = player();
      const now = current();
      const by = text(now?.longBylineText).split(' • ');
      const state = {
        videoId: now?.videoId || '',
        list: p?.getVideoData?.()?.list || '',
        title: text(now?.title),
        artist: by[0] || '',
        album: by.length > 2 ? by[1] : '',
        img: image(now?.thumbnail, 480),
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
  };

  const act = {
    play({ videoId, playlistId, params, time }) {
      const ep = { ...(videoId && { videoId }), ...(playlistId && { playlistId }), ...(params && { params }), ...(time && { startTimeSeconds: Math.floor(time) }) };
      app().handleNavigationEndpoint(videoId ? { watchEndpoint: ep } : { watchPlaylistEndpoint: ep });
    },
    toggle() { video && !video.paused ? player().pauseVideo() : player().playVideo(); },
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
        send({ ev: 'reply', id: m.id, error: String(e?.message || e) });
      }
      return;
    }
    try { act[m.cmd]?.(m); } catch (e) { send({ ev: 'error', error: String(e?.message || e) }); }
    for (const ms of [120, 700]) setTimeout(() => pushState(true), ms);
  };

  let started = false;
  function hello() {
    send({ ev: 'ready', loggedIn: !!window.ytcfg.get('LOGGED_IN') });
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
