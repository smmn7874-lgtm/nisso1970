/* =========================================================
   api.js — データ接続クライアント（Supabase REST 版）
   画面（app.js）からの呼び出し方（API.create / patch / remove / listAll）は従来の Table API と同じ。
   接続先は js/config.js の SUPABASE_CONFIG（公開用キーのみ）。
   ========================================================= */
(function (global) {
  'use strict';

  var TABLES = {
    logs: 'production_logs',
    products: 'product_master'
  };

  var CONFIG = global.SUPABASE_CONFIG || {};
  var BASE_URL = String(CONFIG.url || '').replace(/\/+$/, '');
  var ANON_KEY = String(CONFIG.anonKey || '');

  function ApiError(message, status, payload) {
    this.name = 'ApiError';
    this.message = message;
    this.status = status || 0;
    this.payload = payload || null;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  function messageFromResponse(response, payload) {
    if (payload && typeof payload === 'object') {
      if (typeof payload.message === 'string' && payload.message) return payload.message;
      if (typeof payload.error === 'string' && payload.error) return payload.error;
    }
    if (response.status === 404) return 'データが見つかりませんでした（404）。';
    if (response.status === 413) return 'データ量が大きすぎます（413）。入力を減らしてください。';
    if (response.status === 401 || response.status === 403) return 'この操作は許可されていません（' + response.status + '）。';
    if (response.status >= 500) return 'サーバーでエラーが発生しました（' + response.status + '）。時間をおいて再試行してください。';
    return '通信に失敗しました（' + response.status + '）。';
  }

  function ensureConfig() {
    if (!BASE_URL || !ANON_KEY) {
      throw new ApiError('接続先の設定（js/config.js）がありません。', 0, null);
    }
  }

  // 共通の通信処理。戻り値は { payload, response }
  async function request(path, options) {
    ensureConfig();
    var opts = options || {};
    var headers = {
      // 公開用キーは apikey ヘッダーで送る（Bearer には入れない）
      apikey: ANON_KEY,
      Accept: 'application/json'
    };
    if (opts.prefer) headers.Prefer = opts.prefer;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    var config = {
      method: opts.method || 'GET',
      headers: headers,
      // 別の端末の更新が古い一覧で表示されないよう、HTTPキャッシュを使わない
      cache: 'no-store'
    };
    if (opts.body !== undefined) config.body = JSON.stringify(opts.body);

    var response;
    try {
      response = await fetch(BASE_URL + '/rest/v1/' + path, config);
    } catch (networkError) {
      throw new ApiError('サーバーに接続できません。通信状況を確認してください。', 0, networkError);
    }

    if (response.status === 204) return { payload: null, response: response };

    var text = '';
    try {
      text = await response.text();
    } catch (readError) {
      text = '';
    }

    var payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch (parseError) {
        payload = null;
      }
    }

    if (!response.ok) {
      throw new ApiError(messageFromResponse(response, payload), response.status, payload);
    }
    return { payload: payload, response: response };
  }

  // 画面の並び指定（例：'-work_date'）を Supabase の order 形式（'work_date.desc'）に変換する
  function toOrder(sort) {
    var parts = [];
    if (sort) {
      var desc = sort.charAt(0) === '-';
      var field = desc ? sort.slice(1) : sort;
      if (/^[a-z_]+$/.test(field)) parts.push(field + (desc ? '.desc' : '.asc'));
    }
    // ページ送りの順番を安定させるため、最後に id で並べる
    parts.push('id.asc');
    return parts.join(',');
  }

  // Content-Range（例：0-199/523）から総件数を読む
  function totalFromRange(response, fallback) {
    var range = response.headers.get('content-range') || '';
    var m = range.match(/\/(\d+)$/);
    return m ? Number(m[1]) : fallback;
  }

  function idFilter(id) {
    return 'id=eq.' + encodeURIComponent(id);
  }

  var Api = {
    TABLES: TABLES,

    // 1ページ分の取得。params = { page, limit, sort }
    async list(table, params) {
      var p = params || {};
      var limit = Number(p.limit) > 0 ? Number(p.limit) : 200;
      var page = Number(p.page) > 0 ? Number(p.page) : 1;
      var offset = (page - 1) * limit;
      var path = table + '?select=*' +
        '&order=' + encodeURIComponent(toOrder(p.sort)) +
        '&limit=' + limit + '&offset=' + offset;

      var result = await request(path, { method: 'GET', prefer: 'count=exact' });
      var rows = Array.isArray(result.payload) ? result.payload : [];
      return {
        rows: rows,
        total: totalFromRange(result.response, offset + rows.length),
        page: page,
        limit: limit,
        schema: null
      };
    },

    // 全件取得（上限ページ数でストッパー）
    async listAll(table, options) {
      var opts = options || {};
      var limit = opts.limit || 200;
      var maxPages = opts.maxPages || 30;
      var sort = opts.sort;
      var collected = [];
      var page = 1;
      var total = Infinity;

      while (page <= maxPages) {
        var result = await Api.list(table, { page: page, limit: limit, sort: sort });
        collected = collected.concat(result.rows);
        total = result.total;
        if (!result.rows.length || collected.length >= total) break;
        page += 1;
      }
      return collected;
    },

    async get(table, id) {
      var result = await request(table + '?select=*&' + idFilter(id) + '&limit=1', { method: 'GET' });
      var row = Array.isArray(result.payload) ? result.payload[0] : null;
      if (!row) throw new ApiError('データが見つかりませんでした（404）。', 404, null);
      return row;
    },

    // 新規作成。作成されたレコードを返す
    async create(table, data) {
      var result = await request(table, {
        method: 'POST',
        body: data,
        prefer: 'return=representation'
      });
      var row = Array.isArray(result.payload) ? result.payload[0] : result.payload;
      return row || null;
    },

    // 部分更新（送った項目だけを書き換える。送っていない項目は消えない）
    async patch(table, id, data) {
      var result = await request(table + '?' + idFilter(id), {
        method: 'PATCH',
        body: data,
        prefer: 'return=representation'
      });
      var rows = Array.isArray(result.payload) ? result.payload : [];
      // 更新対象が無かった場合は、成功扱いにせず 404 とする
      if (!rows.length) throw new ApiError('データが見つかりませんでした（404）。', 404, null);
      return rows[0];
    },

    // 全項目の置き換えは行わず、部分更新（PATCH）と同じ扱いにする（既存の値を消さないため）
    async update(table, id, data) {
      return Api.patch(table, id, data);
    },

    async remove(table, id) {
      var result = await request(table + '?' + idFilter(id), {
        method: 'DELETE',
        prefer: 'return=representation'
      });
      var rows = Array.isArray(result.payload) ? result.payload : [];
      if (!rows.length) throw new ApiError('データが見つかりませんでした（404）。', 404, null);
      return null;
    },

    ApiError: ApiError
  };

  global.ProdApi = Api;
})(window);
