/* =========================================================
   api.js — Table API クライアント
   相対URL `tables/{table}` を必ず維持する（プレビュー/本番で namespace が異なるため）
   ========================================================= */
(function (global) {
  'use strict';

  var TABLES = {
    logs: 'production_logs',
    products: 'product_master'
  };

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
      if (typeof payload.error === 'string' && payload.error) return payload.error;
      if (typeof payload.message === 'string' && payload.message) return payload.message;
    }
    if (response.status === 404) return 'データが見つかりませんでした（404）。';
    if (response.status === 413) return 'データ量が大きすぎます（413）。入力を減らしてください。';
    if (response.status === 401 || response.status === 403) return 'この操作は許可されていません（' + response.status + '）。';
    if (response.status >= 500) return 'サーバーでエラーが発生しました（' + response.status + '）。時間をおいて再試行してください。';
    return '通信に失敗しました（' + response.status + '）。';
  }

  async function request(url, options) {
    // 記録は複数の端末・インストール版から共有して更新されるため、
    // ブラウザのHTTPキャッシュから古い一覧が返らないようにする
    var config = Object.assign({ headers: {}, cache: 'no-store' }, options || {});
    if (config.body && !config.headers['Content-Type']) {
      config.headers['Content-Type'] = 'application/json';
    }

    var response;
    try {
      response = await fetch(url, config);
    } catch (networkError) {
      throw new ApiError('サーバーに接続できません。通信状況を確認してください。', 0, networkError);
    }

    if (response.status === 204) return null;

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
    return payload;
  }

  function buildQuery(params) {
    var parts = [];
    Object.keys(params || {}).forEach(function (key) {
      var value = params[key];
      if (value === undefined || value === null || value === '') return;
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  function tablePath(table, suffix) {
    return 'tables/' + table + (suffix ? '/' + encodeURIComponent(suffix) : '');
  }

  var Api = {
    TABLES: TABLES,

    async list(table, params) { // { page, limit, search, sort }
      var query = buildQuery(params);
      var payload = await request(tablePath(table) + query, { method: 'GET' });
      var rows = payload && Array.isArray(payload.data) ? payload.data : [];
      return {
        rows: rows,
        total: payload && typeof payload.total === 'number' ? payload.total : rows.length,
        page: payload && payload.page ? payload.page : 1,
        limit: payload && payload.limit ? payload.limit : rows.length,
        schema: payload ? payload.schema : null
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
      return request(tablePath(table, id), { method: 'GET' });
    },

    async create(table, data) {
      return request(tablePath(table), { method: 'POST', body: JSON.stringify(data) });
    },

    async update(table, id, data) {
      return request(tablePath(table, id), { method: 'PUT', body: JSON.stringify(data) });
    },

    async patch(table, id, data) {
      return request(tablePath(table, id), { method: 'PATCH', body: JSON.stringify(data) });
    },

    async remove(table, id) {
      return request(tablePath(table, id), { method: 'DELETE' });
    },

    ApiError: ApiError
  };

  global.ProdApi = Api;
})(window);
