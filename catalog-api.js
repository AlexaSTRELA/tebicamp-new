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
  const pageSize = 2;
  const query = new URLSearchParams({
    select: fields.join(','), is_published: 'eq.true', status: `in.(${statuses.join(',')})`,
    order: 'slug.asc', limit: String(pageSize)
  });
  const safeSlug = slug => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug || '');
  const seed = window.TEBICAMP_CATALOG_SEED || [];
  const photoFolder = '/storage/v1/object/public/catalog-photos/';
  const localPhoto = /^assets\/catalog\/[a-z0-9-]+\/[\w.-]+\.(?:jpe?g|png|webp|avif)$/i;
  const uuidPhoto = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:jpe?g|png|webp|avif)$/i;
  let snapshotRequest, catalogRequest;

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

  async function liveCatalog() {
    // Small responses avoid connections that stall partway through the full catalog.
    const deadline = Date.now() + 7000;
    const pageQuery = new URLSearchParams(query);
    const rows = [];
    let lastSlug = '';
    while (Date.now() < deadline) {
      const page = await read(base + '/rest/v1/catalog_items?' + pageQuery, {
        cache: 'no-store', headers: { apikey: publishableKey, Accept: 'application/json' }
      }, readLiveRows, deadline - Date.now());
      if (!Array.isArray(page)) return null;
      rows.push(...page);
      if (page.length < pageSize) {
        return publicRows(rows).sort((a, b) =>
          ((a.display_order ?? Infinity) - (b.display_order ?? Infinity)) ||
          ((Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0)) ||
          a.slug.localeCompare(b.slug));
      }
      const next = page.at(-1)?.slug;
      if (!safeSlug(next) || next === lastSlug) return null;
      lastSlug = next;
      pageQuery.set('slug', 'gt.' + lastSlug);
    }
    return null;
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
    snapshotRequest ||= read('catalog-data.js', { cache: 'no-cache' }, async response => parseSnapshot(await response.text()));
    return snapshotRequest;
  }

  function load({ refresh = false } = {}) {
    if (refresh) snapshotRequest = catalogRequest = undefined;
    catalogRequest ||= Promise.all([
      liveCatalog(),
      snapshot()
    ]).then(([live, mirror]) => {
      if (live) {
        return { items: live.map(row => normalizePhotos(row, url => mirror ? mirror.photo(url) : url)), source: 'live' };
      }
      if (mirror) return { items: mirror.rows, source: 'mirror' };
      throw new Error('Public catalog unavailable');
    });
    return catalogRequest;
  }

  const list = async () => (await load()).items.slice();
  const get = async slug => safeSlug(slug) ? (await load()).items.find(row => row.slug === slug) || null : null;
  const money = n => (Number(n) || 0).toLocaleString('ru-RU') + ' ₽';
  const href = item => 'caravan.html?slug=' + encodeURIComponent(item.slug);
  return { seed, list, get, load, snapshot, money, href, safeSlug };
})();
