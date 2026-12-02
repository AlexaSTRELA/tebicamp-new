window.TB_CATALOG = (() => {
  'use strict';
  const base = 'https://gtbaelazxrapzdkygbsh.supabase.co';
  const publishableKey = 'sb_publishable_wt8VJ9ulkSNHQipnSwBwAw_dSChivV3';
  const statuses = ['available', 'in_transit', 'sold'];
  const fields = [
    'slug', 'legacy_page', 'name', 'year', 'price_rub', 'status', 'is_published', 'is_winter',
    'no_russia_mileage', 'max_weight', 'cover_url', 'home_cover_url', 'photos', 'video_url',
    'lead', 'description_lead', 'paragraphs', 'spec_groups', 'technical_groups', 'equipment',
    'check_groups', 'catalog_facts', 'catalog_meta', 'home_features', 'home_text', 'display_order',
    'expected_at', 'sold_at', 'created_at', 'updated_at'
  ];
  const safeSlug = slug => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug || '');
  const seed = window.TEBICAMP_CATALOG_SEED || [];
  const photoFolder = '/storage/v1/object/public/catalog-photos/';
  const localPhoto = /^assets\/catalog\/[a-z0-9-]+\/[\w.-]+\.(?:jpe?g|png|webp|avif)$/i;
  const uuidPhoto = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:jpe?g|png|webp|avif)$/i;
  let snapshotRequest, catalogRequest;

  // A page restored from the back-forward cache must re-read changed inventory.
  window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload();
  });

  function publicRows(rows) {
    if (!Array.isArray(rows)) throw new Error('Invalid public catalog');
    return rows.filter(row => row?.is_published === true && statuses.includes(row.status) && safeSlug(row.slug));
  }

  async function read(url, options, parse, timeoutMs = 3500) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, credentials: 'omit', signal: controller.signal });
      if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
      return await parse(response);
    } catch (error) {
      console.warn('TeBiCamp catalog:', error);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function readLiveRows(response) {
    if (!response.body?.getReader) return response.json();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        body += decoder.decode(value, { stream: !done });
        if (done) return JSON.parse(body);
        if (!body.trimEnd().endsWith(']')) continue;
        let rows;
        try { rows = JSON.parse(body); } catch { continue; }
        // Some connections deliver the full JSON but never close the response.
        reader.cancel().catch(() => {});
        return rows;
      }
    } finally {
      reader.releaseLock();
    }
  }

  function rest(params) {
    const query = new URLSearchParams({
      is_published: 'eq.true', status: 'in.(' + statuses.join(',') + ')', apikey: publishableKey, ...params
    });
    return read(base + '/rest/v1/catalog_items?' + query, {
      cache: 'no-store', headers: { Accept: 'application/json' }
    }, readLiveRows, 4500);
  }

  // List pages need only public summaries. Request complete photo arrays and
  // descriptions independently, only when opening a caravan.
  const listFields = [
    'slug','legacy_page','name','year','price_rub','status','is_published','is_winter',
    'no_russia_mileage','max_weight','cover_url','home_cover_url','lead','catalog_facts',
    'catalog_meta','home_features','home_text','display_order','expected_at',
    'sold_at','created_at','updated_at'
  ];
  async function loadCatalog() {
    const params = {
      select: listFields.join(','),
      order: 'display_order.asc,created_at.desc,slug.asc'
    };
    const loadLive = async () => {
      let index = null;
      const warmRequest = window.TB_CATALOG_WARM_REQUEST;
      if (warmRequest) {
        window.TB_CATALOG_WARM_REQUEST = null;
        try {
          const response = await warmRequest;
          if (response?.ok) index = await readLiveRows(response);
        } catch {}
      }
      if (!Array.isArray(index)) index = await rest(params);
      return Array.isArray(index) ? index : null;
    };
    const livePromise = loadLive();
    const mirrorPromise = snapshot();
    const first = await Promise.race([
      livePromise.then(index => ({ type: 'live', index })),
      mirrorPromise.then(mirror => ({ type: 'mirror', mirror }))
    ]);
    const toItems = rows => publicRows(rows).map(row => normalizePhotos(row, url => url));
    if (first.type === 'live' && Array.isArray(first.index)) {
      return { items: toItems(first.index), source: 'live' };
    }
    const mirror = first.type === 'mirror' ? first.mirror : await mirrorPromise;
    if (mirror?.rows?.length) {
      return {
        items: toItems(mirror.rows),
        source: 'mirror',
        refresh: livePromise.then(index => Array.isArray(index) ? {
          items: toItems(index), source: 'live'
        } : null)
      };
    }
    const index = first.type === 'live' ? first.index : await livePromise;
    if (!Array.isArray(index)) throw new Error('Public catalog unavailable');
    return { items: toItems(index), source: 'live' };
  }

  async function getDetail(slug) {
    if (!safeSlug(slug)) return null;
    const [result, mirror] = await Promise.all([
      rest({ select: fields.join(','), slug: 'eq.' + slug, limit: '1' }),
      snapshot()
    ]);
    if (Array.isArray(result)) {
      const row = publicRows(result).find(item => item.slug === slug);
      return row ? normalizePhotos(row, url => mirror ? mirror.photo(url) : url) : null;
    }
    const copy = mirror?.rows.find(row => row.slug === slug);
    const list = await load();
    const current = list.items.find(row => row.slug === slug);
    if (!current) return null;
    // A failed detail read may retain the mirrored description, never an old status or cover.
    const matching = copy?.updated_at === current.updated_at;
    if (matching) return copy;
    const oldPhotos = copy?.photos || [];
    const cover = current.cover_url || current.home_cover_url;
    const photos = cover ? [{url:cover,thumb:cover},...oldPhotos.filter(p=>p.url!==cover)] : oldPhotos;
    return {...copy,...current,photos,detail_stale:true};
  }

  function normalizePhotos(row, resolve) {
    return {
      ...row,
      cover_url: resolve(row.cover_url),
      home_cover_url: resolve(row.home_cover_url),
      photos: (Array.isArray(row.photos) ? row.photos : []).map(photo => {
        if (typeof photo === 'string') {
          const url = resolve(photo);
          return { url, thumb: url };
        }
        return { ...photo, url: resolve(photo?.url), thumb: resolve(photo?.thumb) };
      }).filter(photo => photo.url)
    };
  }

  function parseSnapshot(text) {
    const lines = text.split('\n');
    function assignment(name) {
      const prefix = `window.${name} = `;
      const line = lines.find(line => line.startsWith(prefix))?.trimEnd();
      return line?.endsWith(';') ? JSON.parse(line.slice(prefix.length, -1)) : null;
    }
    const rows = publicRows(assignment('TEBICAMP_CATALOG_DATA'))
      .map(row => normalizePhotos(row, url => url));
    const paths = assignment('TEBICAMP_CATALOG_PHOTO_MIRRORS');
    const oldPaths = new Map();
    // Snapshots from before the mapping was exported used the same UUID as the upload.
    if (!paths) {
      for (const row of rows) {
        const urls = [row.cover_url, row.home_cover_url, ...row.photos.flatMap(photo => [photo.url, photo.thumb])];
        for (const url of urls) {
          if (!localPhoto.test(url)) continue;
          const name = url.split('/').pop();
          if (uuidPhoto.test(name)) oldPaths.set(name, url);
        }
      }
    }
    return {
      rows,
      photo(url) {
        if (typeof url !== 'string' || !url.startsWith(base + photoFolder)) return url;
        if (paths && Object.hasOwn(paths, url) && localPhoto.test(paths[url])) return paths[url];
        const name = url.split('/').pop();
        return oldPaths.get(name) || url;
      }
    };
  }

  function snapshot() {
    snapshotRequest ||= read('catalog-data.js?refresh=' + Date.now(), { cache: 'no-store' }, async response => parseSnapshot(await response.text()));
    return snapshotRequest;
  }

  function load({ refresh = false } = {}) {
    if (refresh) snapshotRequest = catalogRequest = undefined;
    catalogRequest ||= loadCatalog();
    return catalogRequest;
  }

  const list = async () => (await load()).items.slice();
  const get = getDetail;
  const money = n => (Number(n) || 0).toLocaleString('ru-RU') + ' ₽';
  const href = item => 'caravan.html?slug=' + encodeURIComponent(item.slug);
  return { seed, list, get, load, snapshot, money, href, safeSlug };
})();
